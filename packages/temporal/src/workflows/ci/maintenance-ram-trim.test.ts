import { expect, test, vi } from "vitest";
import { ApplicationFailure } from "@temporalio/common";
import { TestWorkflowEnvironment } from "@temporalio/testing";
import { Worker } from "@temporalio/worker";
import type {
  MaintenanceObservation,
  MaintenanceRequest,
} from "#shared/ci-maintenance.ts";
import type {
  RamPoolTrimObservation,
  RamPoolTrimStatus,
} from "#shared/ci-ram/ci-ram-pool-trim.ts";
import { TASK_QUEUES } from "#shared/task-queues.ts";
import {
  RAM_TRIM_ON_FULL_PATCH,
  RAM_TRIM_PATCH,
  RAM_TRIM_SAMPLE_PATCH,
} from "./maintenance-ram-trim.ts";
import {
  patchIds,
  withMaintenanceWorkers,
} from "./maintenance-test-support.ts";
import { workflowBundleFor } from "#workflows/testing/test-bundle.ts";

const WORKFLOWS = new URL("../index.ts", import.meta.url).pathname;
const GIB = 1024 ** 3;
const POOL = "1234567890123456789";
const ALLOC = 6 * GIB;
const SOURCE = "c".repeat(40);
const clockStart = Date.parse("2026-12-09T12:00:00.000Z");

/** liskov's RAM pool as the trim activities see it, on a test-driven clock. */
function fakePool() {
  const pool: {
    minutes: number;
    state: string;
    driftBytes: number;
    trim: RamPoolTrimStatus;
    /** Seconds the route was published before the activity read it. */
    routeAgeSeconds: number;
    failObserve: boolean;
    requests: { poolGuid: string; driftBytes: number }[];
  } = {
    minutes: 0,
    state: "ready",
    driftBytes: 0,
    trim: "idle",
    routeAgeSeconds: 10,
    failObserve: false,
    requests: [],
  };
  const now = () => clockStart + pool.minutes * 60_000;
  const activities = {
    observeCiRamPoolTrim: (): RamPoolTrimObservation => {
      // Non-retryable, so the tick does not wait out retry backoff.
      if (pool.failObserve)
        throw ApplicationFailure.nonRetryable("kubectl exec timed out");
      return {
        observedAt: new Date(now()).toISOString(),
        route: {
          state: pool.state,
          poolGuid: POOL,
          residentBytes: String(ALLOC + pool.driftBytes),
          allocBytes: String(ALLOC),
          publishedAt: String(now() / 1000 - pool.routeAgeSeconds),
        },
        trim: pool.trim,
      };
    },
    requestCiRamPoolTrim: (input: { poolGuid: string; driftBytes: number }) => {
      pool.requests.push(input);
      pool.trim = "running";
      return "started";
    },
    sampleCiRamPoolTrim: (poolGuid: string) => {
      if (poolGuid !== POOL) throw new Error("Wrong pool");
      if (pool.requests.length === 1) return null;
      if (pool.requests.length === 3)
        throw ApplicationFailure.nonRetryable("sample failed");
      pool.trim = "idle";
      return {
        finishedAt: new Date(now() + 3000).toISOString(),
        residualDriftBytes: 3 * GIB,
      };
    },
  };
  return { pool, activities };
}

test("the coordinator trims the RAM pool on drift, records the residual, and does not trim again while only the residual remains", async () => {
  const environment = await TestWorkflowEnvironment.createTimeSkipping();
  const { pool, activities } = fakePool();
  const submitted: MaintenanceRequest[] = [];
  // A stream keeps submitting beside the trim check, so a failed check is
  // seen not to hold maintenance back.
  const observation: MaintenanceObservation = {
    enabled: true,
    busy: false,
    pending: null,
    candidates: [],
  };
  const repo = {
    inspectCiMaintenance: () => structuredClone(observation),
    submitCiMaintenance: (request: MaintenanceRequest) => {
      submitted.push(request);
      return 70 + submitted.length;
    },
  };
  pool.driftBytes = 3 * GIB;
  try {
    await withMaintenanceWorkers(
      environment,
      { workflowsPath: WORKFLOWS, repo, infra: activities },
      async () => {
        const handle = await environment.client.workflow.start(
          "runCiMaintenanceCoordinator",
          {
            workflowId: `maintenance-ram-trim-${crypto.randomUUID()}`,
            taskQueue: TASK_QUEUES.WORKFLOWS,
          },
        );
        const memo = async () => {
          const description = await handle.describe();
          return description.memo?.["ciMaintenance"];
        };
        const tick = async (expected: Record<string, unknown>) => {
          pool.minutes += 5;
          await handle.signal("maintenanceTick");
          await vi.waitFor(
            async () => expect(await memo()).toMatchObject(expected),
            { timeout: 20_000 },
          );
        };
        try {
          // 3 GiB of drift on a pool with no trim yet: trim it.
          await vi.waitFor(() => expect(pool.requests).toHaveLength(1), {
            timeout: 20_000,
          });
          expect(pool.requests[0]).toEqual({
            poolGuid: POOL,
            driftBytes: 3 * GIB,
          });
          await vi.waitFor(async () =>
            expect(await memo()).toMatchObject({
              ramTrim: { poolGuid: POOL, requestedAt: expect.any(String) },
              ramTrimObservation:
                "RAM pool drift 3.00 GiB reached the 2.00 GiB trim threshold (residual 0.00 GiB); requested zpool trim",
            }),
          );

          // While it runs, nothing more is asked of the pool.
          pool.driftBytes = Math.round(2.8 * GIB);
          await tick({
            ramTrimObservation:
              "A zpool trim is running on the RAM pool (drift 2.80 GiB)",
          });
          expect(pool.requests).toHaveLength(1);

          // It finishes, leaving 2.5 GiB in extents no trim returns. The
          // first tick that sees it stopped waits for a newer route.
          pool.trim = "idle";
          pool.driftBytes = 2.5 * GIB;
          await tick({
            ramTrim: { poolGuid: POOL, finishedAt: expect.any(String) },
            ramTrimObservation:
              "RAM pool trim finished; awaiting a route published after it to record the residual drift",
          });
          await tick({
            ramTrim: { poolGuid: POOL, residualDriftBytes: 2.5 * GIB },
            ramTrimObservation:
              "RAM pool drift 2.50 GiB is under the 4.50 GiB trim threshold (residual 2.50 GiB)",
          });

          // Drift past the threshold alone, but not past the residual plus
          // the threshold, is no reason to trim again.
          pool.driftBytes = 4 * GIB;
          await tick({
            ramTrimObservation:
              "RAM pool drift 4.00 GiB is under the 4.50 GiB trim threshold (residual 2.50 GiB)",
          });
          expect(pool.requests).toHaveLength(1);

          // A failed check is recorded and never fails the tick: the stream
          // beside it still submits.
          pool.failObserve = true;
          observation.candidates = [
            {
              kind: "release-notes",
              source: SOURCE,
              fingerprint: "release-1",
              frozen: false,
            },
          ];
          await tick({
            ramTrim: { residualDriftBytes: 2.5 * GIB },
            ramTrimObservation:
              "RAM pool trim check failed (Activity task failed); other maintenance continues",
          });
          expect(submitted).toHaveLength(1);
          observation.candidates = [];

          // Past the residual plus the threshold: trim again.
          pool.failObserve = false;
          pool.driftBytes = 4.5 * GIB;
          await tick({
            ramTrim: {
              poolGuid: POOL,
              finishedAt: expect.any(String),
              residualDriftBytes: 3 * GIB,
            },
            ramTrimObservation: `RAM pool drift 4.50 GiB reached the 4.50 GiB trim threshold (residual 2.50 GiB); requested zpool trim; post-trim residual ${String(3 * GIB)} bytes`,
          });
          expect(pool.requests).toEqual([
            { poolGuid: POOL, driftBytes: 3 * GIB },
            { poolGuid: POOL, driftBytes: 4.5 * GIB },
          ]);
          // The very next tick sees +0.50 GiB of new drift while full.
          // It is reclaimable, not part of the 3 GiB residual.
          pool.state = "full";
          pool.driftBytes = 3.5 * GIB;
          await tick({
            ramTrim: { poolGuid: POOL, requestedAt: expect.any(String) },
            ramTrimObservation:
              "RAM pool drift 3.50 GiB reached the 3.25 GiB trim threshold (residual 3.00 GiB); requested zpool trim; residual sample failed (Activity task failed); checking again next tick",
          });
          expect(await memo()).not.toHaveProperty("ramTrim.residualDriftBytes");
          expect(pool.requests).toHaveLength(3);
          expect(pool.requests[2]).toEqual({
            poolGuid: POOL,
            driftBytes: 3.5 * GIB,
          });

          const history = await handle.fetchHistory();
          expect(patchIds(history)).toContain(RAM_TRIM_PATCH);
          expect(patchIds(history)).toContain(RAM_TRIM_ON_FULL_PATCH);
          expect(patchIds(history)).toContain(RAM_TRIM_SAMPLE_PATCH);
          await Worker.runReplayHistory(
            { workflowBundle: await workflowBundleFor(WORKFLOWS) },
            history,
          );
        } finally {
          await handle.terminate("Test complete");
        }
      },
    );
  } finally {
    await environment.teardown();
  }
}, 120_000);
