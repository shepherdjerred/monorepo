import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { expect, test } from "vitest";
import type { HeartbeatBatchInput } from "@shepherdjerred/agent-identity/registry-contract";
import { runAgentDaemonLoop } from "#lib/agent/daemon.ts";
import { HerdrClient } from "#lib/agent/herdr.ts";
import { defaultAgentReporterPaths } from "#lib/agent/state.ts";

test("the loop reports when run as the CLI runs it, with no onTick", async () => {
  const home = await mkdtemp(path.join(os.tmpdir(), "agent-daemon-loop-"));
  const controller = new AbortController();
  const timer = setTimeout(() => {
    controller.abort();
  }, 2000);
  const batches: HeartbeatBatchInput[] = [];
  try {
    await runAgentDaemonLoop(
      {
        herdr: new HerdrClient(() =>
          Promise.resolve({
            exitCode: 0,
            stdout: JSON.stringify({ terminals: [] }),
            stderr: "",
          }),
        ),
        client: {
          heartbeatBatch: (batch) => {
            batches.push(batch);
            controller.abort();
            return Promise.resolve({
              processed: 0,
              endedKeys: [],
              snapshotsRecorded: 0,
            });
          },
        },
        paths: defaultAgentReporterPaths(home),
        machineId: "karpathy",
      },
      { intervalSec: 1, signal: controller.signal },
    );
  } finally {
    clearTimeout(timer);
    await rm(home, { recursive: true, force: true });
  }
  expect(batches).toHaveLength(1);
  expect(batches[0]?.hostVitals?.machineId).toBe("karpathy");
});
