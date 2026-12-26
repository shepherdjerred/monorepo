import { describe, expect, it, vi } from "vitest";
import { IncidentSweepDriver } from "#domain/dispatch/incident-sweep.ts";
import type {
  ExecutionRuntime,
  IncidentSweepOutcome,
  RuntimeWorkerConfig,
} from "#domain/execution-runtime.ts";

const T0 = new Date("2026-12-22T23:00:00.000Z");

function worker(id: string): RuntimeWorkerConfig {
  return { id, host: id, user: "jerred", port: 22, platform: "darwin" };
}
const WORKERS = [worker("asleep"), worker("stale"), worker("current")];

const SWEPT: IncidentSweepOutcome = {
  ok: true,
  report: {
    spawned: [],
    spawnFailed: [],
    exhausted: [],
    oldestUnownedSeconds: 2400,
    spawnDisabled: false,
  },
};

function runtimeFor(outcomes: Record<string, IncidentSweepOutcome>) {
  const sweepIncidents = vi.fn((target: RuntimeWorkerConfig) =>
    Promise.resolve(
      outcomes[target.id] ?? { ok: false as const, error: "exited 2" },
    ),
  );
  const runtime: ExecutionRuntime = {
    kind: "herdr",
    probeWorkers: (workers) =>
      Promise.resolve(
        workers.map((entry) => ({
          workerId: entry.id,
          reachable: entry.id !== "asleep",
          checkedAt: T0.toISOString(),
          liveSessions: [],
          error: null,
        })),
      ),
    startRun: vi.fn(),
    deliverGuidance: vi.fn(),
    stopRun: vi.fn(),
    sweepIncidents,
  };
  return { runtime, sweepIncidents };
}

describe("IncidentSweepDriver", () => {
  it("skips unreachable hosts and moves past one that cannot sweep", async () => {
    const { runtime, sweepIncidents } = runtimeFor({ current: SWEPT });
    const driver = new IncidentSweepDriver(runtime, WORKERS, () => T0);

    driver.start();
    driver.start();
    await driver.settled();

    const swept = sweepIncidents.mock.calls.map(([target]) => target.id);
    expect(swept.filter((id) => id === "current")).toHaveLength(1);
    expect(swept).not.toContain("asleep");
    expect(driver.metrics()).toEqual({
      oldestUnownedSeconds: 2400,
      lastSuccessAt: T0,
    });
  });

  it("keeps the last success time and reports when no host can sweep", async () => {
    let now = T0;
    const { runtime } = runtimeFor({});
    const reported: string[] = [];
    const driver = new IncidentSweepDriver(
      runtime,
      WORKERS,
      () => now,
      (_message, _error, { operation }) => reported.push(operation),
    );
    now = new Date(T0.getTime() + 3_600_000);

    driver.start();
    await driver.settled();

    expect(driver.metrics()).toEqual({
      oldestUnownedSeconds: null,
      lastSuccessAt: T0,
    });
    expect(new Set(reported)).toEqual(new Set(["incident-sweep-worker"]));
  });
});
