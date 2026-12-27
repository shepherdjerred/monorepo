// Self-contained MLX embedding wrapper — no cross-package dependency

import path from "node:path";
import { z } from "zod";

const ReadyMessageSchema = z.object({
  ready: z.boolean().optional(),
  error: z.string().optional(),
});

const EmbedResponseSchema = z.object({
  embeddings: z.array(z.array(z.number())).optional(),
  error: z.string().optional(),
});

type StdinWriter = {
  write: (data: string) => void;
  flush: () => void;
  end: () => void;
};

type ReadResult = {
  value: Uint8Array | undefined;
  done: boolean;
};

type TypedReader = {
  read: () => Promise<ReadResult>;
  cancel: () => Promise<void>;
};

function getReader(stdout: ReadableStream<Uint8Array>): TypedReader {
  const raw = stdout.getReader();
  return {
    async read(): Promise<ReadResult> {
      const result = await raw.read();
      return { value: result.value, done: result.done };
    },
    async cancel(): Promise<void> {
      await raw.cancel();
    },
  };
}

function getStdinWriter(proc: ReturnType<typeof Bun.spawn>): StdinWriter {
  const stdin = proc.stdin;
  if (typeof stdin === "number" || stdin == null) {
    throw new Error("Process stdin not available");
  }
  return stdin;
}

const EMBED_SERVER_SCRIPT_PATH = path.resolve(
  import.meta.dir,
  "../../scripts/embed_server.py",
);

export async function probeEmbeddingAvailability(
  start: () => Promise<void>,
  cleanup: () => Promise<void>,
): Promise<boolean> {
  try {
    await start();
    return true;
  } catch (startupError) {
    try {
      await cleanup();
    } catch (cleanupError) {
      throw new AggregateError(
        [startupError, cleanupError],
        "Embedding server startup and cleanup failed",
        { cause: cleanupError },
      );
    }
    return false;
  }
}

export class EmbeddingClient {
  private proc: ReturnType<typeof Bun.spawn> | null = null;
  private reader: TypedReader | null = null;
  private readonly decoder = new TextDecoder();
  private lineBuffer = "";
  private ready = false;
  private available: boolean | null = null;

  async isAvailable(): Promise<boolean> {
    if (this.available != null) return this.available;
    if (!(await this.isUvAvailable())) {
      this.available = false;
      return false;
    }

    this.available = await probeEmbeddingAvailability(
      async () => {
        await this.startServer();
      },
      async () => {
        await this.cleanupProcess();
      },
    );
    return this.available;
  }

  private async isUvAvailable(): Promise<boolean> {
    try {
      const check = Bun.spawn(["uv", "--version"], {
        stdout: "pipe",
        stderr: "pipe",
        windowsHide: true,
      });
      return (await check.exited) === 0;
    } catch {
      return false;
    }
  }

  async ensureStarted(): Promise<void> {
    if (this.ready && this.proc != null) return;
    if (!(await this.isAvailable())) {
      throw new Error(
        "Embedding server is unavailable; use keyword search instead",
      );
    }
    if (!this.ready || this.proc == null) {
      throw new Error("Embedding server availability state is inconsistent");
    }
  }

  private async startServer(): Promise<void> {
    if (this.proc != null) await this.cleanupProcess();

    this.proc = Bun.spawn(
      ["uv", "run", "--locked", "--script", EMBED_SERVER_SCRIPT_PATH],
      {
        stdin: "pipe",
        stdout: "pipe",
        stderr: "inherit",
        windowsHide: true,
      },
    );
    const stdout = this.proc.stdout;
    if (typeof stdout === "number" || stdout == null) {
      throw new Error("Embedding server stdout not available");
    }
    this.reader = getReader(stdout);
    // Long timeout: first run may install deps via uv
    const firstLine = await this.readLine(300_000);
    if (firstLine == null) throw new Error("Embedding server did not start");
    const msg = ReadyMessageSchema.parse(JSON.parse(firstLine));
    if (msg.error != null && msg.error !== "") throw new Error(msg.error);
    this.ready = true;
  }

  private resetProcessState(): void {
    this.proc = null;
    this.reader = null;
    this.lineBuffer = "";
    this.ready = false;
  }

  private async cleanupProcess(): Promise<void> {
    const proc = this.proc;
    const reader = this.reader;

    try {
      if (proc != null) {
        if (proc.exitCode === null) proc.kill();
        await proc.exited;
      }
      await reader?.cancel();
    } finally {
      this.resetProcessState();
    }
  }

  async embed(texts: string[]): Promise<number[][]> {
    await this.ensureStarted();
    if (this.proc == null) throw new Error("Embedding server not running");
    const request = JSON.stringify({ texts }) + "\n";
    const stdin = getStdinWriter(this.proc);
    stdin.write(request);
    stdin.flush();
    const responseLine = await this.readLine();
    if (responseLine == null)
      throw new Error("Embedding server returned no response");
    const response = EmbedResponseSchema.parse(JSON.parse(responseLine));
    if (response.error != null && response.error !== "")
      throw new Error(`Embedding error: ${response.error}`);
    if (!response.embeddings) throw new Error("No embeddings in response");
    return response.embeddings;
  }

  private async readLine(timeoutMs = 60_000): Promise<string | null> {
    if (this.reader == null) return null;
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const newlineIdx = this.lineBuffer.indexOf("\n");
      if (newlineIdx !== -1) {
        const line = this.lineBuffer.slice(0, newlineIdx);
        this.lineBuffer = this.lineBuffer.slice(newlineIdx + 1);
        return line;
      }
      if (Date.now() > deadline)
        throw new Error("Embedding server read timeout");
      let timeoutId: ReturnType<typeof setTimeout> | undefined;
      const timeout = new Promise<never>((_, reject) => {
        timeoutId = setTimeout(
          () => {
            reject(new Error("Embedding server read timeout"));
          },
          Math.max(1000, deadline - Date.now()),
        );
      });
      let result: ReadResult;
      try {
        result = await Promise.race([this.reader.read(), timeout]);
      } finally {
        if (timeoutId !== undefined) clearTimeout(timeoutId);
      }
      if (result.done)
        return this.lineBuffer.length > 0 ? this.lineBuffer : null;
      if (result.value != null)
        this.lineBuffer += this.decoder.decode(result.value, { stream: true });
    }
  }

  async shutdown(): Promise<void> {
    const proc = this.proc;
    if (proc == null) return;

    let shutdownError: Error | undefined;
    try {
      const stdin = getStdinWriter(proc);
      stdin.end();
      const exitCode = await proc.exited;
      if (exitCode !== 0) {
        shutdownError = new Error(
          `Embedding server exited with code ${String(exitCode)}`,
        );
      }
    } catch (error) {
      shutdownError =
        error instanceof Error
          ? error
          : new Error("Embedding server shutdown failed", { cause: error });
    }

    try {
      await this.cleanupProcess();
    } catch (cleanupError) {
      const normalizedCleanupError =
        cleanupError instanceof Error
          ? cleanupError
          : new Error("Embedding server cleanup failed", {
              cause: cleanupError,
            });
      if (shutdownError !== undefined) {
        throw new AggregateError(
          [shutdownError, normalizedCleanupError],
          "Embedding server shutdown and cleanup failed",
          { cause: cleanupError },
        );
      }
      throw normalizedCleanupError;
    }
    if (shutdownError !== undefined) throw shutdownError;
  }
}
