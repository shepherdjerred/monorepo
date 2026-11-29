import { open, readdir, rename, stat, unlink } from "node:fs/promises";
import type { FileHandle } from "node:fs/promises";
import path from "node:path";
import { Transform, type Readable } from "node:stream";
import { Counter, Gauge } from "prom-client";
import type { Logger } from "@shepherdjerred/discord-plays-core/logger.ts";
import { registry } from "@shepherdjerred/discord-plays-core/observability/metrics.ts";
import type { NativeGameId } from "#src/games/formats.ts";

const limits = {
  bytes: 4 * 1024 ** 3,
  ageMs: 72 * 60 * 60 * 1000,
  queueBytes: 1024 ** 2,
};
const recordingFile =
  /^(?<game>mkwii|melee|brawl)-(?<sessionId>[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})-\d+-(?<encoderRun>\d+)\.(?:recording|partial\.nut|nut)$/;
const runs = new Counter({
  name: "arcade_recording_runs_total",
  help: "Arcade gameplay recorder runs by result",
  labelNames: ["game", "result"],
  registers: [registry],
});
const storageBytes = new Gauge({
  name: "arcade_recording_bytes",
  help: "Arcade gameplay recording storage in use",
  registers: [registry],
});

type Result =
  "complete" | "backpressure" | "storage_limit" | "io_error" | "interrupted";
type SavedRun = { name: string; bytes: number; endedAt: number };
type RecordingRun = {
  name: string;
  handle?: FileHandle;
  bytes: number;
  reservedBytes: number;
  queuedBytes: number;
  enabled?: boolean;
  finishing: boolean;
  failure?: Exclude<Result, "complete">;
};

/**
 * Observe the existing mux while forwarding its bytes to Go Live. The only
 * queue owned by the recording branch is bounded independently of the player.
 */
export class GameplayRecordings {
  private readonly saved: SavedRun[] = [];
  private usedBytes = 0;
  private loaded = false;
  private operations = Promise.resolve();

  private constructor(
    private readonly root: string,
    private readonly logger: Logger,
    private readonly enabled: () => Promise<boolean>,
    private readonly policy: typeof limits,
  ) {}

  static async create(
    root: string,
    logger: Logger,
    enabled: () => Promise<boolean>,
    policy = limits,
  ): Promise<GameplayRecordings> {
    const recorder = new GameplayRecordings(root, logger, enabled, policy);
    try {
      await recorder.load();
    } catch (error) {
      logger.warn("Arcade recording storage unavailable", { error });
    }
    return recorder;
  }

  forSession(
    sessionId: string,
    game: NativeGameId,
    setRecording: (active: boolean) => void,
  ) {
    let sequence = 0;
    let current: RecordingRun | undefined;
    let closeCurrent: (() => void) | undefined;
    return {
      open: (source: Readable): Readable => {
        closeCurrent?.();
        const encoderRun = ++sequence;
        const run: RecordingRun = {
          name: `${game}-${sessionId}-${String(Date.now())}-${String(encoderRun)}`,
          bytes: 0,
          reservedBytes: 0,
          queuedBytes: 0,
          finishing: false,
        };
        current = run;
        const status = (active: boolean) => {
          if (current === run) setRecording(active);
        };
        const finish = (failure?: Exclude<Result, "complete">) => {
          if (run.finishing) return;
          run.finishing = true;
          if (failure !== undefined) run.failure ??= failure;
          status(false);
          this.schedule(async () => {
            await this.finish(run, game, sessionId, encoderRun);
          });
        };
        closeCurrent = () => {
          finish("interrupted");
        };
        const tee = new Transform({
          transform: (chunk: Buffer, _encoding, next) => {
            if (!run.finishing && run.enabled !== false) {
              if (run.queuedBytes + chunk.length > this.policy.queueBytes) {
                finish("backpressure");
              } else {
                run.queuedBytes += chunk.length;
                this.schedule(async () => {
                  try {
                    await this.write(run, chunk, status);
                    if (run.failure !== undefined) finish(run.failure);
                  } catch (error) {
                    this.logger.warn("Arcade recording write failed", {
                      game,
                      sessionId,
                      recording: run.name,
                      error,
                    });
                    run.failure = "io_error";
                    finish(run.failure);
                  } finally {
                    run.queuedBytes -= chunk.length;
                  }
                });
              }
            }
            next(null, chunk);
          },
          flush: (next) => {
            finish();
            next();
          },
          destroy: (error, next) => {
            finish("interrupted");
            next(error);
          },
        });
        const upstreamFailed = (error: Error) => {
          tee.destroy(error);
        };
        const upstreamClosed = () => {
          if (!source.readableEnded) tee.destroy();
        };
        source.once("error", upstreamFailed);
        source.once("close", upstreamClosed);
        tee.once("close", () => {
          source.off("error", upstreamFailed);
          source.off("close", upstreamClosed);
        });
        return source.pipe(tee);
      },
      close: async () => {
        closeCurrent?.();
        await this.operations;
      },
    };
  }

  private schedule(operation: () => Promise<void>): void {
    this.operations = this.runAfter(this.operations, operation);
  }

  private async runAfter(
    previous: Promise<void>,
    operation: () => Promise<void>,
  ): Promise<void> {
    try {
      await previous;
      await operation();
    } catch (error) {
      this.logger.warn("Arcade recording storage operation failed", { error });
    }
  }

  private async load(): Promise<void> {
    // Require the configured mount to exist before recording.
    const files: SavedRun[] = [];
    for (const entry of await readdir(this.root, { withFileTypes: true })) {
      if (!entry.isFile()) continue;
      const identity = recordingFile.exec(entry.name)?.groups;
      if (identity === undefined) continue;
      let name = entry.name;
      if (name.endsWith(".recording")) {
        name = name.replace(/\.recording$/, ".partial.nut");
        await rename(
          path.join(this.root, entry.name),
          path.join(this.root, name),
        );
        this.logger.warn("Arcade recording recovered", {
          ...identity,
          file: name,
        });
      }
      const file = await stat(path.join(this.root, name));
      files.push({ name, bytes: file.size, endedAt: file.mtimeMs });
    }
    this.saved.splice(
      0,
      this.saved.length,
      ...files.sort((a, b) => a.endedAt - b.endedAt),
    );
    this.usedBytes = this.saved.reduce((sum, file) => sum + file.bytes, 0);
    storageBytes.set(this.usedBytes);
    await this.prune(0);
    this.loaded = true;
  }

  private async prune(required: number): Promise<void> {
    const cutoff = Date.now() - this.policy.ageMs;
    for (
      let oldest = this.saved[0];
      oldest !== undefined;
      oldest = this.saved[0]
    ) {
      if (
        oldest.endedAt > cutoff &&
        this.usedBytes + required <= this.policy.bytes
      )
        break;
      await unlink(path.join(this.root, oldest.name));
      this.saved.shift();
      this.usedBytes -= oldest.bytes;
      storageBytes.set(this.usedBytes);
    }
  }

  private async write(
    run: RecordingRun,
    chunk: Buffer,
    status: (active: boolean) => void,
  ): Promise<void> {
    if (run.failure !== undefined) return;
    run.enabled ??= await this.enabled();
    if (!run.enabled) return;
    if (!this.loaded) await this.load();
    if (
      run.handle === undefined ||
      this.usedBytes + chunk.length > this.policy.bytes
    )
      await this.prune(chunk.length);
    if (this.usedBytes + chunk.length > this.policy.bytes) {
      run.failure = "storage_limit";
      return;
    }
    run.handle ??= await open(
      path.join(this.root, `${run.name}.recording`),
      "wx",
      0o600,
    );
    run.reservedBytes += chunk.length;
    this.usedBytes += chunk.length;
    storageBytes.set(this.usedBytes);
    await run.handle.writeFile(chunk);
    run.bytes += chunk.length;
    if (!run.finishing && run.bytes === chunk.length) status(true);
  }

  private async finish(
    run: RecordingRun,
    game: NativeGameId,
    sessionId: string,
    encoderRun: number,
  ): Promise<void> {
    if (run.enabled === false) return;
    let result: Result = run.failure ?? "complete";
    let file: string | undefined;
    try {
      if (run.handle !== undefined) {
        let size: number;
        try {
          const fileStatus = await run.handle.stat();
          size = fileStatus.size;
        } finally {
          await run.handle.close();
        }
        const active = path.join(this.root, `${run.name}.recording`);
        if (size === 0) {
          await unlink(active);
        } else {
          const completed = `${run.name}.${result === "complete" ? "" : "partial."}nut`;
          await rename(active, path.join(this.root, completed));
          file = completed;
          this.saved.push({ name: file, bytes: size, endedAt: Date.now() });
        }
        this.usedBytes += size - run.reservedBytes;
        storageBytes.set(this.usedBytes);
      }
      if (this.loaded) await this.prune(0);
    } catch (error) {
      result = "io_error";
      this.logger.warn("Arcade recording finalization failed", {
        sessionId,
        error,
      });
    }
    runs.inc({ game, result });
    const fields = {
      game,
      sessionId,
      encoderRun,
      result,
      file,
      bytes: run.bytes,
    };
    if (result === "complete")
      this.logger.info("Arcade recording saved", fields);
    else this.logger.warn("Arcade recording incomplete", fields);
  }
}
