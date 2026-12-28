import { mkdtemp, readdir, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, test } from "vitest";
import { replayWorkflowFile } from "./process.ts";
import {
  closeMovieRoleFixture,
  closeMovieRoleFixtureSequential,
  createMovieRoleEnvironment,
  mediaWorkflowWorkerScript,
  movieWorkflowChildEnvironment,
  pinnedMovieRuntimes,
  startMovieWorkflowWorker,
} from "./role-worker.ts";

test("replay transport drains both child streams and retains a nonzero exit", async () => {
  const resolved = Bun.spawnSync(["mise", "which", "node"], {
    stdout: "pipe",
    stderr: "inherit",
    env: Bun.env,
    windowsHide: true,
  });
  expect(resolved.exitCode).toBe(0);
  const node = resolved.stdout.toString().trim();
  const directory = await mkdtemp(
    path.join(tmpdir(), "media-replay-transport-"),
  );
  try {
    const script = path.join(directory, "replay.mjs");
    await Bun.write(
      script,
      String.raw`
import { readFile } from "node:fs/promises";
import { once } from "node:events";
if (process.argv[2] !== "replay") throw new Error("Unexpected command");
const exitCode = JSON.parse(await readFile(process.argv[3], "utf8"));
if (!process.stdout.write("x".repeat(1024 * 1024))) await once(process.stdout, "drain");
if (!process.stderr.write("synthetic replay failure\\n".repeat(65536))) await once(process.stderr, "drain");
process.exitCode = exitCode;
`,
    );
    const filename = path.join(directory, "history.json");
    const input = {
      node,
      script,
      filename,
      childEnvironment: { PATH: "/usr/bin:/bin" },
    };
    await Bun.write(filename, "0");
    await expect(replayWorkflowFile(input)).resolves.toBeUndefined();
    await Bun.write(filename, "7");
    await expect(replayWorkflowFile(input)).rejects.toThrow(
      "synthetic replay failure",
    );
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test.each(
  (["paired", "sequential"] as const).flatMap((mode) =>
    [false, true].map((failed) => ({ mode, failed })),
  ),
)(
  "$mode role cleanup retains its failure-order boundary: $failed",
  async ({ mode, failed }) => {
    const directory = await mkdtemp(path.join(tmpdir(), "media-role-cleanup-"));
    const calls: string[] = [];
    const failure = new Error("synthetic Activity drainage failure");
    const running = Promise.resolve().then(() => {
      calls.push("drained");
      if (failed) throw failure;
    });
    const input = {
      workers: [
        {
          shutdown: () => {
            calls.push("shutdown");
          },
        },
      ],
      running: [running],
      workflow: {
        kill: () => {
          calls.push("stop-node");
        },
        get exited() {
          calls.push("node-exited");
          return Promise.resolve(0);
        },
      },
      fixture: {
        close: async () => {
          calls.push("close-fixture");
        },
      },
      environment: {
        teardown: async () => {
          calls.push("teardown");
        },
      },
      directory,
    };
    const result =
      mode === "paired"
        ? closeMovieRoleFixture(input)
        : closeMovieRoleFixtureSequential({
            ...input,
            stopActivities: async () => {
              for (const worker of input.workers) worker.shutdown();
              await Promise.all(input.running);
            },
          });
    await (failed
      ? expect(result).rejects.toBe(failure)
      : expect(result).resolves.toBeUndefined());
    expect(calls).toEqual([
      "shutdown",
      "drained",
      ...(mode === "sequential" && failed ? [] : ["stop-node", "node-exited"]),
      "close-fixture",
      "teardown",
    ]);
    await expect(stat(directory)).rejects.toMatchObject({ code: "ENOENT" });
  },
);

test("spawned workflow-worker exits within seconds when its parent stdin pipe closes abruptly without SIGTERM", async () => {
  const { temporal, node } = pinnedMovieRuntimes();
  const directory = await mkdtemp(
    path.join(tmpdir(), "media-workflow-worker-eof-"),
  );
  const tendDir = await mkdtemp(path.join(tmpdir(), "media-tend-leases-"));
  const previousTendDir = Bun.env["TOOLKIT_TEND_DIR"];
  Bun.env["TOOLKIT_TEND_DIR"] = tendDir;

  let environment:
    | Awaited<ReturnType<typeof createMovieRoleEnvironment>>
    | undefined;
  let workflow:
    | Awaited<ReturnType<typeof startMovieWorkflowWorker>>
    | undefined;

  try {
    environment = await createMovieRoleEnvironment(temporal);
    const leaseEntries = await readdir(path.join(tendDir, "leases"));
    expect(leaseEntries).toHaveLength(1);

    workflow = await startMovieWorkflowWorker({
      node,
      script: mediaWorkflowWorkerScript,
      address: environment.address,
      directory,
      childEnvironment: movieWorkflowChildEnvironment(),
    });
    expect(workflow.exitCode).toBeNull();
    expect(() => process.kill(workflow?.pid ?? 0, 0)).not.toThrow();

    // Simulate parent SIGKILL: kernel closes the parent's write end of stdin
    // without delivering SIGTERM to the child Node worker.
    const closedAt = performance.now();
    await workflow.stdin.end();
    const exitCode = await workflow.exited;
    const elapsedMs = performance.now() - closedAt;

    expect(exitCode).toBe(0);
    expect(elapsedMs).toBeLessThan(5000);
    expect(() => process.kill(workflow?.pid ?? 0, 0)).toThrow();
  } finally {
    if (previousTendDir === undefined) {
      delete Bun.env["TOOLKIT_TEND_DIR"];
    } else {
      Bun.env["TOOLKIT_TEND_DIR"] = previousTendDir;
    }
    if (workflow?.exitCode === null) {
      workflow.kill("SIGKILL");
      await workflow.exited;
    }
    if (environment !== undefined) {
      await environment.teardown();
      const remainingLeases = await readdir(path.join(tendDir, "leases"));
      expect(remainingLeases).toEqual([]);
    }
    await rm(directory, { recursive: true, force: true });
    await rm(tendDir, { recursive: true, force: true });
  }
}, 60_000);
