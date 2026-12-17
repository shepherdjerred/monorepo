import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import os from "node:os";
import path from "node:path";
import { z } from "zod";
import { it, expect } from "vitest";
import { ownPrismGame } from "#daemon/prism-lifetime.ts";
import type { LaunchSpec } from "#daemon/client-launch.ts";

it("follows the native game after Prism forwards launch and refuses to signal a reused or unrelated PID", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "prism-life-"));
  const game = Bun.spawn(["bun", "-e", "process.stdin.resume()"], {
    stdin: "pipe",
    stdout: "ignore",
    stderr: "ignore",
    windowsHide: true,
  });
  const spec: LaunchSpec = {
    repoRoot: directory,
    bootstrapPath: path.join(directory, "bootstrap.json"),
    bootstrap: {
      socket: path.join(directory, "client.sock"),
      artifacts: directory,
      server: "mc.ts-mc.net:25565",
    },
    gameDir: directory,
    username: "XiguaJerred",
    logPath: path.join(directory, "client.log"),
  };
  const observed = Promise.withResolvers<undefined>();
  const server = createServer((socket) => {
    socket.setEncoding("utf8");
    socket.once("data", (chunk) => {
      const request = z
        .object({ id: z.string() })
        .parse(JSON.parse(chunk.toString()));
      socket.end(
        `${JSON.stringify({ version: 1, id: request.id, ok: true, result: { pid: game.pid } })}\n`,
      );
      observed.resolve(undefined);
    });
  });
  await new Promise<void>((resolve) => {
    server.listen(spec.bootstrap.socket, resolve);
  });
  const cleaned: boolean[] = [];
  const owned = ownPrismGame(
    spec,
    {
      pid: 9999,
      exited: Promise.resolve(0),
      exitCode: () => 0,
      kill: () => {
        throw new Error(
          "Forwarded launcher must not receive a signal after native ownership",
        );
      },
    },
    (completed) => {
      cleaned.push(completed);
      return Promise.resolve();
    },
  );
  try {
    await observed.promise;
    const deadline = performance.now() + 2000;
    while (owned.pid !== game.pid && performance.now() < deadline)
      await Bun.sleep(1);
    expect(owned.pid).toBe(game.pid);
    expect(owned.exitCode()).toBeNull();
    expect(cleaned).toEqual([]);
    await expect(owned.kill("SIGTERM")).rejects.toThrow(
      "capture-session identity differs",
    );
    expect(game.exitCode).toBeNull();
    game.kill();
    await game.exited;
    expect(await owned.exited).toBe(0);
    expect(cleaned).toEqual([true]);
  } finally {
    game.kill();
    await game.exited;
    server.close();
    await rm(directory, { recursive: true, force: true });
  }
});

it("fails fast with an actionable diagnostic when Prism stalls in EnsureAvailableMemory", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "prism-mem-"));
  try {
    const prismLogPath = path.join(directory, "PrismLauncher-0.log");
    await writeFile(
      prismLogPath,
      '0.100 D Task "EnsureAvailableMemory(0x99)" starting\n',
    );
    const spec: LaunchSpec = {
      repoRoot: directory,
      bootstrapPath: path.join(directory, "bootstrap.json"),
      bootstrap: {
        socket: path.join(directory, "client.sock"),
        artifacts: directory,
        server: "mc.ts-mc.net:25565",
      },
      gameDir: directory,
      username: "XiguaJerred",
      logPath: path.join(directory, "client.log"),
    };
    const cleaned: boolean[] = [];
    const owned = ownPrismGame(
      spec,
      {
        pid: 9999,
        exited: Promise.resolve(0),
        exitCode: () => 0,
        kill: () => {
          // Synthetic forwarded launcher is already exited.
        },
      },
      (completed) => {
        cleaned.push(completed);
        return Promise.resolve();
      },
      { prismLogPath, prismLogOffset: 0, memoryPromptGraceMs: 30 },
    );
    expect(await owned.exited).toBe(1);
    expect(owned.exitCode()).toBe(1);
    expect(owned.failureReason?.()).toContain("EnsureAvailableMemory");
    expect(cleaned).toEqual([false]);
    expect(await readFile(spec.logPath, "utf8")).toContain(
      "EnsureAvailableMemory",
    );
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
