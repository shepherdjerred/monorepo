import { expect, test, vi } from "vitest";
import { Context } from "@temporalio/activity";
import {
  ApplicationFailure,
  defaultPayloadConverter,
} from "@temporalio/common";
import type { WorkflowHandle } from "@temporalio/client";
import { TestWorkflowEnvironment } from "@temporalio/testing";
import { Worker } from "@temporalio/worker";
import { parseCiMaintenanceHealthMemo } from "#activities/ops/ci-maintenance/ci-maintenance-health.ts";
import {
  buildCiMaintenanceAlerts,
  isFiringAlert,
} from "#shared/alerts/ci-maintenance-alert.ts";
import { TASK_QUEUES } from "#shared/task-queues.ts";
import type {
  CiMaintenanceKind,
  MaintenanceObservation,
  MaintenanceRequest,
} from "#shared/ci-maintenance.ts";
import { workflowBundleFor } from "#workflows/testing/test-bundle.ts";
import { idleRamPoolTrim } from "./maintenance-test-support.ts";

const workflowsPath = new URL("../index.ts", import.meta.url).pathname;
const beforePath = new URL(
  "fixtures/ci-maintenance-before-bounded-stalls.ts",
  import.meta.url,
).pathname;
const beforeTrackingPath = new URL(
  "fixtures/ci-maintenance-before-inspection-tracking.ts",
  import.meta.url,
).pathname;
const BOUNDED_PATCH = "ci-maintenance-bounded-stalls-v1";
const AUTO_UNBLOCK_PATCH = "ci-maintenance-auto-unblock-fingerprint-v1";
const TRACKING_PATCH = "ci-maintenance-inspection-tracking-v1";
const GOLDEN_RAM_PATCH = "ci-maintenance-golden-ram-v1";
const RAM_TRIM_PATCH = "ci-maintenance-ram-trim-v1";
const RAM_TRIM_ON_FULL_PATCH = "ci-maintenance-ram-trim-on-full-v1";
const source = "c".repeat(40);
const clockStart = Date.parse("2026-11-27T04:00:00.000Z");

type FakeWoodpecker = {
  minutes: number;
  fingerprintVersion: number;
  receipt: MaintenanceObservation["pending"];
  submitted: MaintenanceRequest[];
  /** What the queue evidence shows when the coordinator checks a long-queued request. */
  queue: "backlog" | "bypassed" | "unconfirmed" | "unreadable";
  checks: MaintenanceRequest[];
  canceled: MaintenanceRequest[];
  /**
   * `truncated` fails every inspection, as a main tree too large for one
   * GitHub listing does. `hung` never finishes one, as with no poller or a
   * held slot; it ends only when the worker shuts down.
   */
  inspection: "ok" | "truncated" | "hung";
};

/** Fake Woodpecker with the real inspection's shape and a test-driven clock. */
function fakeMaintenance(
  kinds: readonly CiMaintenanceKind[],
  inspection: FakeWoodpecker["inspection"] = "ok",
) {
  const world: FakeWoodpecker = {
    minutes: 0,
    fingerprintVersion: 1,
    receipt: null,
    submitted: [],
    queue: "backlog",
    checks: [],
    canceled: [],
    inspection,
  };
  const activities = {
    inspectCiMaintenance: async (
      pending: MaintenanceRequest | null,
    ): Promise<MaintenanceObservation> => {
      if (world.inspection === "hung") return await Context.current().cancelled;
      // Non-retryable, so the test clock does not wait out retry backoff.
      if (world.inspection === "truncated")
        throw ApplicationFailure.nonRetryable(
          "GitHub source tree was truncated",
        );
      return {
        enabled: true,
        busy: false,
        // The real activity lists candidates only when nothing is pending.
        candidates:
          pending === null
            ? kinds.map((kind) => ({
                kind,
                source,
                fingerprint: `${kind}-v${String(world.fingerprintVersion)}`,
                frozen: false,
              }))
            : [],
        pending: pending === null ? null : structuredClone(world.receipt),
        observedAt: new Date(clockStart + world.minutes * 60_000).toISOString(),
      };
    },
    submitCiMaintenance: (request: MaintenanceRequest) => {
      world.submitted.push(request);
      const number = 100 + world.submitted.length;
      world.receipt = { number, status: "pending", source, startedWork: false };
      return number;
    },
    cancelStuckCiMaintenance: (request: MaintenanceRequest) => {
      world.checks.push(request);
      if (world.queue === "unreadable")
        throw new Error("Woodpecker queue HTTP 503");
      if (world.queue === "backlog")
        return {
          outcome: "waiting",
          detail: "40 older pr-pool task(s) are ahead of it in the queue",
        };
      world.canceled.push(request);
      return world.queue === "bypassed"
        ? {
            outcome: "canceled",
            detail:
              "1 newer pr-pool task(s) started ahead of it, so no agent takes it",
          }
        : {
            outcome: "uncertain",
            detail: "cancel returned HTTP 409; still queued",
          };
    },
  };
  const settle = (status: string, startedWork = false) => {
    if (world.receipt === null) throw new Error("Nothing was submitted");
    world.receipt = { ...world.receipt, status, startedWork };
  };
  return { world, activities, settle };
}

async function startWorkflowWorker(
  environment: TestWorkflowEnvironment,
  path: string,
) {
  const worker = await Worker.create({
    connection: environment.nativeConnection,
    namespace: "default",
    taskQueue: TASK_QUEUES.WORKFLOWS,
    workflowBundle: await workflowBundleFor(path),
    // No sticky cache: a swapped-in worker takes the next task at once, and
    // every task replays the whole history, including the pre-patch part.
    maxCachedWorkflows: 0,
  });
  const run = worker.run();
  return async () => {
    worker.shutdown();
    await run;
  };
}

type HistoryEvent = NonNullable<
  Awaited<ReturnType<WorkflowHandle["fetchHistory"]>>["events"]
>[number];

/** The patch a marker event records, if it is a patch marker. */
function patchId(event: HistoryEvent | undefined): string | undefined {
  const payload =
    event?.markerRecordedEventAttributes?.details?.["patch-data"]
      ?.payloads?.[0];
  return payload === undefined || payload === null
    ? undefined
    : defaultPayloadConverter.fromPayload<{ id: string }>(payload).id;
}

function isUpsert(event: HistoryEvent) {
  return (
    event.workflowPropertiesModifiedEventAttributes !== undefined &&
    event.workflowPropertiesModifiedEventAttributes !== null
  );
}

function isSearchAttributeUpsert(event: HistoryEvent | undefined) {
  return (
    event?.upsertWorkflowSearchAttributesEventAttributes !== undefined &&
    event.upsertWorkflowSearchAttributesEventAttributes !== null
  );
}

/**
 * The upsert that records when tracking began follows its patch marker; the
 * SDK records the patch's search attribute between them.
 */
function isTrackingUpsert(events: readonly HistoryEvent[], index: number) {
  const event = events[index];
  if (event === undefined || !isUpsert(event)) return false;
  let previous = index - 1;
  while (isSearchAttributeUpsert(events[previous])) previous--;
  return patchId(events[previous]) === TRACKING_PATCH;
}

/**
 * The infra worker's RAM golden read, which the coordinator makes beside every
 * NVMe golden candidate, and the RAM pool trim check that ends every tick.
 * Neither proposes work here.
 */
async function startInfraWorker(environment: TestWorkflowEnvironment) {
  const worker = await Worker.create({
    connection: environment.nativeConnection,
    namespace: "default",
    taskQueue: TASK_QUEUES.INFRA,
    activities: { inspectCiWorkspaceGoldenRam: () => null, ...idleRamPoolTrim },
  });
  const run = worker.run();
  return async () => {
    worker.shutdown();
    await run;
  };
}

/** Each tick ends with one memo upsert; the tracking upsert is the only other. */
function coordinatorDriver(handle: WorkflowHandle) {
  let ticks = 1;
  const memoOnce = async (check: (events: HistoryEvent[]) => void) => {
    await vi.waitFor(
      async () => {
        const history = await handle.fetchHistory();
        check(history.events ?? []);
      },
      { timeout: 30_000, interval: 50 },
    );
    const description = await handle.describe();
    return description.memo?.["ciMaintenance"];
  };
  const awaitTicks = async () =>
    await memoOnce((events) => {
      const tickEnds = events.filter(
        (event, index) => isUpsert(event) && !isTrackingUpsert(events, index),
      );
      expect(tickEnds).toHaveLength(ticks);
    });
  return {
    started: awaitTicks,
    async tick() {
      ticks++;
      await handle.signal("maintenanceTick");
      return await awaitTicks();
    },
    /** Signals a first tracked tick that will not finish; the memo once its inspection is scheduled. */
    async trackedTickScheduled() {
      await handle.signal("maintenanceTick");
      return await memoOnce((events) => {
        const tracked = events.findIndex((_, index) =>
          isTrackingUpsert(events, index),
        );
        expect(tracked).toBeGreaterThan(0);
        expect(
          events
            .slice(tracked)
            .map(
              (event) =>
                event.activityTaskScheduledEventAttributes?.activityType?.name,
            ),
        ).toContain("inspectCiMaintenance");
      });
    },
  };
}

async function expectCleanReplay(handle: WorkflowHandle) {
  const history = await handle.fetchHistory();
  const events = history.events ?? [];
  expect(
    events.some(
      (event) =>
        event.workflowTaskFailedEventAttributes !== undefined &&
        event.workflowTaskFailedEventAttributes !== null,
    ),
  ).toBe(false);
  await Worker.runReplayHistory(
    { workflowBundle: await workflowBundleFor(workflowsPath) },
    history,
  );
  return events;
}

/** Patch IDs in the order the history recorded their markers. */
async function patchMarkers(handle: WorkflowHandle) {
  const history = await handle.fetchHistory();
  return (history.events ?? []).flatMap((event) => {
    const id = patchId(event);
    return id === undefined ? [] : [id];
  });
}

test("an upgraded coordinator replays its unbounded retries, then blocks after six more", async () => {
  const environment = await TestWorkflowEnvironment.createTimeSkipping();
  const { world, activities, settle } = fakeMaintenance(["workspace-golden"]);
  const activityWorker = await Worker.create({
    connection: environment.nativeConnection,
    namespace: "default",
    taskQueue: TASK_QUEUES.REPO_AUTOMATION,
    activities,
  });
  const activityRun = activityWorker.run();
  const stopInfra = await startInfraWorker(environment);
  const stopBefore = await startWorkflowWorker(environment, beforePath);
  let stopAfter: (() => Promise<void>) | undefined;
  const handle = await environment.client.workflow.start(
    "runCiMaintenanceCoordinator",
    {
      workflowId: `maintenance-upgrade-${crypto.randomUUID()}`,
      taskQueue: TASK_QUEUES.WORKFLOWS,
    },
  );
  try {
    const coordinator = coordinatorDriver(handle);
    await coordinator.started();
    expect(world.submitted).toHaveLength(1);
    // The deployed coordinator retries a pre-work error without bound.
    for (let ending = 1; ending <= 8; ending++) {
      settle("error");
      world.minutes += 5;
      expect(await coordinator.tick()).toMatchObject({
        pending: null,
        blocked: {},
      });
      world.minutes += 5;
      await coordinator.tick();
      expect(world.submitted).toHaveLength(ending + 1);
    }

    // The upgraded worker replays that history, then counts from zero.
    await stopBefore();
    stopAfter = await startWorkflowWorker(environment, workflowsPath);
    for (let ending = 1; ending <= 6; ending++) {
      settle("error");
      world.minutes += 5;
      expect(await coordinator.tick()).toMatchObject({
        pending: null,
        blocked: {},
        preWorkRetries: { "workspace-golden": ending },
        observation: `Pipeline ${String(108 + ending)} ended error before starting work; retry ${String(ending)} of 6 next tick`,
      });
      world.minutes += 5;
      await coordinator.tick();
    }
    expect(world.submitted).toHaveLength(15);
    settle("error");
    world.minutes += 5;
    expect(await coordinator.tick()).toMatchObject({
      pending: null,
      blocked: {
        "workspace-golden": {
          requestId: world.submitted.at(-1)?.requestId,
          reason:
            "Pipeline 115 ended error before starting work after 6 automatic retries; inspect before retrying",
          blockedAt: "2026-11-27T06:25:00.000Z",
        },
      },
      preWorkRetries: {},
    });
    world.minutes += 5;
    await coordinator.tick();
    expect(world.submitted).toHaveLength(15);

    await expectCleanReplay(handle);
    // The RAM pool trim check ends the first upgraded tick; the RAM golden
    // kind's marker follows on the next, beside the NVMe golden candidate.
    expect(await patchMarkers(handle)).toEqual([
      TRACKING_PATCH,
      BOUNDED_PATCH,
      AUTO_UNBLOCK_PATCH,
      RAM_TRIM_PATCH,
      RAM_TRIM_ON_FULL_PATCH,
      GOLDEN_RAM_PATCH,
    ]);
  } finally {
    await handle.terminate("Test complete");
    await (stopAfter ?? stopBefore)();
    await stopInfra();
    activityWorker.shutdown();
    await activityRun;
    await environment.teardown();
  }
}, 120_000);

/**
 * A coordinator with the fake Woodpecker, replayed by the new code and torn
 * down afterwards. It starts on `recordedBy`; `upgrade` swaps in the new code.
 */
async function withCoordinator(
  kinds: readonly CiMaintenanceKind[],
  run: (input: {
    world: FakeWoodpecker;
    settle: (status: string, startedWork?: boolean) => void;
    coordinator: ReturnType<typeof coordinatorDriver>;
    handle: WorkflowHandle;
    upgrade: () => Promise<void>;
  }) => Promise<void>,
  {
    recordedBy = workflowsPath,
    inspection,
  }: { recordedBy?: string; inspection?: FakeWoodpecker["inspection"] } = {},
) {
  const environment = await TestWorkflowEnvironment.createTimeSkipping();
  const { world, activities, settle } = fakeMaintenance(kinds, inspection);
  const activityWorker = await Worker.create({
    connection: environment.nativeConnection,
    namespace: "default",
    taskQueue: TASK_QUEUES.REPO_AUTOMATION,
    activities,
  });
  const activityRun = activityWorker.run();
  const stopInfra = await startInfraWorker(environment);
  let stop = await startWorkflowWorker(environment, recordedBy);
  const upgrade = async () => {
    await stop();
    stop = await startWorkflowWorker(environment, workflowsPath);
  };
  const handle = await environment.client.workflow.start(
    "runCiMaintenanceCoordinator",
    {
      workflowId: `maintenance-${crypto.randomUUID()}`,
      taskQueue: TASK_QUEUES.WORKFLOWS,
    },
  );
  try {
    const coordinator = coordinatorDriver(handle);
    await coordinator.started();
    await run({ world, settle, coordinator, handle, upgrade });
    await expectCleanReplay(handle);
  } finally {
    await handle.terminate("Test complete");
    await stop();
    await stopInfra();
    activityWorker.shutdown();
    await activityRun;
    await environment.teardown();
  }
}

function clock(world: FakeWoodpecker) {
  return new Date(clockStart + world.minutes * 60_000);
}

/** The occurrences the health check would publish for this memo. */
function firingFor(memo: unknown, at: Date) {
  return buildCiMaintenanceAlerts(
    {
      coordinator: {
        state: parseCiMaintenanceHealthMemo(memo),
        dispatch: "on",
      },
    },
    at,
  )
    .filter((alert) => isFiringAlert(alert))
    .map((alert) =>
      [alert.labels["alertname"], alert.labels["stream"]]
        .filter((part) => part !== undefined)
        .join(":"),
    );
}

test("long backlog: no cancel and the stalled alert fires; bypassed: cancel, and a stream stuck three times blocks", async () => {
  await withCoordinator(["workspace-golden"], async (input) => {
    const { world, settle, coordinator } = input;
    // Behind a FIFO backlog, past the bound: checked every tick, never canceled.
    world.minutes += 125;
    expect(await coordinator.tick()).toMatchObject({
      pending: { pipeline: 101, queuedSince: "2026-11-27T04:00:00.000Z" },
      observation:
        "Pipeline 101 has waited since 2026-11-27T04:00:00.000Z but is not stuck: 40 older pr-pool task(s) are ahead of it in the queue",
    });
    world.minutes += 30;
    const waiting = await coordinator.tick();
    expect(waiting).not.toHaveProperty("pending.cancelRequestedAt");
    expect(world.checks).toHaveLength(2);
    expect(world.canceled).toHaveLength(0);
    expect(waiting).toMatchObject({ pending: { lastQueueCheck: "waiting" } });
    // Behind older work it pages only once it has waited 8 h.
    expect(firingFor(waiting, clock(world))).toEqual([]);
    expect(
      firingFor(waiting, new Date(clockStart + 8.1 * 60 * 60_000)),
    ).toContain("CiMaintenanceRequestStalled");

    // Bypassed by newer work in its pool: canceled once, then rotated.
    for (let round = 1; round <= 3; round++) {
      const pipeline = String(100 + round);
      if (round > 1) {
        // Past the bound but still behind the backlog: no cancel yet.
        world.minutes += 125;
        expect(await coordinator.tick()).not.toHaveProperty(
          "pending.cancelRequestedAt",
        );
      }
      world.queue = "bypassed";
      world.minutes += 5;
      expect(await coordinator.tick()).toMatchObject({
        observation: `Canceled pipeline ${pipeline} because 1 newer pr-pool task(s) started ahead of it, so no agent takes it; awaiting read-back`,
      });
      expect(world.canceled).toHaveLength(round);
      settle("killed");
      world.minutes += 5;
      const settled = await coordinator.tick();
      if (round < 3) {
        expect(settled).toMatchObject({
          pending: null,
          ageOuts: { "workspace-golden": round },
          observation: `Aged out pipeline ${pipeline} after it got stuck in the queue (${String(round)} of 3); rotating to the next stream`,
        });
        world.minutes += 5;
        await coordinator.tick();
        expect(world.submitted).toHaveLength(round + 1);
        world.queue = "backlog";
      } else {
        expect(settled).toMatchObject({
          pending: null,
          blocked: {
            "workspace-golden": {
              reason:
                "Pipeline 103 was aged out of the queue 3 times in a row with evidence it could not run; check its agent pool and labels before retrying",
            },
          },
        });
        // Evaluated 31 minutes on without a tick between, so the silent
        // coordinator pages too.
        expect(
          firingFor(settled, new Date(clock(world).getTime() + 31 * 60_000)),
        ).toEqual([
          "CiMaintenanceStreamBlocked:workspace-golden",
          "CiMaintenanceCoordinatorStalled",
        ]);
      }
    }
    world.minutes += 5;
    await coordinator.tick();
    expect(world.submitted).toHaveLength(3);
  });
}, 120_000);

test("a request stuck in the queue is canceled once and every stream gets a turn", async () => {
  await withCoordinator(
    ["release-notes", "ci-images", "workspace-golden"],
    async ({ world, settle, coordinator }) => {
      world.queue = "bypassed";
      for (let turn = 0; turn < 3; turn++) {
        const request = world.submitted.at(-1);
        if (request === undefined) throw new Error("Nothing was submitted");
        const pipeline = String(101 + turn);
        world.minutes += 60;
        expect(await coordinator.tick()).toMatchObject({
          pending: {
            requestId: request.requestId,
            queuedSince: request.queuedSince,
          },
          observation: `Pipeline ${pipeline} is pending`,
        });
        expect(world.canceled).toHaveLength(turn);

        world.minutes += 60;
        expect(await coordinator.tick()).toMatchObject({
          pending: {
            requestId: request.requestId,
            cancelRequestedAt: clock(world).toISOString(),
          },
        });
        // Still queued after the cancel: never cancel again, wait for read-back.
        world.minutes += 5;
        await coordinator.tick();
        expect(world.canceled.map((canceled) => canceled.requestId)).toEqual(
          world.submitted.slice(0, turn + 1).map((sent) => sent.requestId),
        );

        settle("killed");
        world.minutes += 5;
        expect(await coordinator.tick()).toMatchObject({
          pending: null,
          blocked: {},
        });
        world.minutes += 5;
        await coordinator.tick();
        expect(world.submitted).toHaveLength(turn + 2);
      }
      // Round-robin: an aged-out stream waits for every other stream's turn.
      expect(world.submitted.map((request) => request.kind)).toEqual([
        "workspace-golden",
        "release-notes",
        "ci-images",
        "workspace-golden",
      ]);
      expect(await coordinator.tick()).not.toHaveProperty("preWorkRetries");
    },
  );
}, 120_000);

test("an unconfirmed cancel is never sent again; a check that failed before any cancel runs again", async () => {
  await withCoordinator(["ci-images"], async ({ world, coordinator }) => {
    world.queue = "unreadable";
    world.minutes += 125;
    expect(await coordinator.tick()).toMatchObject({
      observation:
        "Could not check whether pipeline 101 is stuck; checking again next tick",
    });
    const failed = await coordinator.tick();
    expect(failed).not.toHaveProperty("pending.cancelRequestedAt");
    expect(failed).toMatchObject({ pending: { lastQueueCheck: "failed" } });
    expect(world.checks).toHaveLength(2);
    // A failing check pages at 2.5 h; a backlog would not until 8 h.
    expect(firingFor(failed, new Date(clockStart + 153 * 60_000))).toEqual([
      "CiMaintenanceRequestStalled",
    ]);

    world.queue = "unconfirmed";
    world.minutes += 5;
    expect(await coordinator.tick()).toMatchObject({
      pending: { cancelRequestedAt: clock(world).toISOString() },
      observation:
        "Cancel of pipeline 101 is unconfirmed (cancel returned HTTP 409; still queued); awaiting read-back without another cancel",
    });
    for (let tick = 0; tick < 3; tick++) {
      world.minutes += 5;
      await coordinator.tick();
    }
    expect(world.checks).toHaveLength(3);
    expect(world.canceled).toHaveLength(1);
  });
}, 120_000);

test("a coordinator that has never completed an inspection pages once it is tracked, and recovery clears it", async () => {
  await withCoordinator(
    [],
    async ({ world, coordinator, handle, upgrade }) => {
      // The deployed code dates only successful inspections.
      const deployed = await coordinator.tick();
      expect(deployed).toMatchObject({
        observation: "Maintenance inspection failed; no new submission",
      });
      expect(deployed).not.toHaveProperty("inspectedAt");
      expect(deployed).not.toHaveProperty("inspectionTrackedSince");
      // A memo with neither field predates tracking and is never judged.
      expect(
        firingFor(deployed, new Date(clockStart + 24 * 60 * 60_000)),
      ).toEqual([]);

      await upgrade();
      const tracked = await coordinator.tick();
      const since =
        parseCiMaintenanceHealthMemo(tracked)?.inspectionTrackedSince;
      if (since === undefined)
        throw new Error("The upgraded tick did not start tracking");
      expect(tracked).not.toHaveProperty("inspectedAt");
      const tracking = (minutes: number) =>
        new Date(Date.parse(since) + minutes * 60_000);
      expect(firingFor(tracked, tracking(29))).toEqual([]);
      expect(firingFor(tracked, tracking(31))).toEqual([
        "CiMaintenanceCoordinatorStalled",
      ]);
      // Later failures keep the first tracked time.
      expect(await coordinator.tick()).toMatchObject({
        inspectionTrackedSince: since,
      });

      // Inspections recover 35 minutes after tracking began.
      world.inspection = "ok";
      world.minutes = (tracking(35).getTime() - clockStart) / 60_000;
      const recovered = await coordinator.tick();
      expect(recovered).toMatchObject({
        inspectedAt: clock(world).toISOString(),
        inspectionTrackedSince: since,
      });
      expect(
        firingFor(recovered, new Date(clock(world).getTime() + 60_000)),
      ).toEqual([]);
      // The failed tracked ticks still ended with the RAM pool trim check.
      expect(await patchMarkers(handle)).toEqual([
        TRACKING_PATCH,
        RAM_TRIM_PATCH,
        RAM_TRIM_ON_FULL_PATCH,
        BOUNDED_PATCH,
        AUTO_UNBLOCK_PATCH,
      ]);
    },
    { recordedBy: beforeTrackingPath, inspection: "truncated" },
  );
}, 120_000);

test("a first tracked tick whose inspection never finishes still pages", async () => {
  await withCoordinator(
    [],
    async ({ world, coordinator, handle, upgrade }) => {
      await upgrade();
      world.inspection = "hung";
      // The tick holds on its inspection; the memo already dates tracking.
      const memo = await coordinator.trackedTickScheduled();
      const since = parseCiMaintenanceHealthMemo(memo)?.inspectionTrackedSince;
      if (since === undefined)
        throw new Error("Tracking was not durable before the inspection");
      expect(memo).toMatchObject({
        observation: "Maintenance inspection failed; no new submission",
      });
      expect(memo).not.toHaveProperty("inspectedAt");
      expect(
        firingFor(memo, new Date(Date.parse(since) + 31 * 60_000)),
      ).toEqual(["CiMaintenanceCoordinatorStalled"]);
      expect(await patchMarkers(handle)).toEqual([TRACKING_PATCH]);
    },
    { recordedBy: beforeTrackingPath, inspection: "truncated" },
  );
}, 120_000);

test("an upgrade over a coordinator that has inspected replays, and its last inspection still governs", async () => {
  await withCoordinator(
    ["ci-images"],
    async ({ world, coordinator, handle, upgrade }) => {
      // The deployed code inspected and submitted at 04:00, then stopped inspecting.
      world.inspection = "truncated";
      world.minutes += 5;
      expect(await coordinator.tick()).toMatchObject({
        inspectedAt: "2026-11-27T04:00:00.000Z",
        pending: { pipeline: 101 },
      });
      expect(await patchMarkers(handle)).toEqual([BOUNDED_PATCH]);

      await upgrade();
      world.minutes += 5;
      const upgraded = await coordinator.tick();
      expect(upgraded).toMatchObject({
        inspectedAt: "2026-11-27T04:00:00.000Z",
        inspectionTrackedSince: expect.any(String),
        observation: "Maintenance inspection failed; no new submission",
      });
      // Judged from the last success, not from when tracking began.
      expect(firingFor(upgraded, new Date(clockStart + 31 * 60_000))).toEqual([
        "CiMaintenanceCoordinatorStalled",
      ]);

      world.inspection = "ok";
      world.minutes += 5;
      expect(await coordinator.tick()).toMatchObject({
        inspectedAt: clock(world).toISOString(),
        observation: "Pipeline 101 is pending",
      });
      expect(await patchMarkers(handle)).toEqual([
        BOUNDED_PATCH,
        TRACKING_PATCH,
        RAM_TRIM_PATCH,
        RAM_TRIM_ON_FULL_PATCH,
        AUTO_UNBLOCK_PATCH,
      ]);
    },
    { recordedBy: beforeTrackingPath },
  );
}, 120_000);

test("a tick publishes health beside the wake, tolerates an unregistered health activity, and a pre-patch tick replays", async () => {
  const environment = await TestWorkflowEnvironment.createTimeSkipping();
  const calls: string[] = [];
  let health: "ok" | "fails" | "unregistered" = "ok";
  const connection = {
    connection: environment.nativeConnection,
    namespace: "default",
  };
  // A Worker runs once, so every tick gets its own three workers.
  const runTick = async (path: string) => {
    const repo = await Worker.create({
      ...connection,
      taskQueue: TASK_QUEUES.REPO_AUTOMATION,
      activities: {
        wakeCiMaintenance: () => {
          calls.push("wake");
        },
      },
    });
    const ops = await Worker.create({
      ...connection,
      taskQueue: TASK_QUEUES.OPS,
      activities:
        health === "unregistered"
          ? { collectOpsTemporal: () => ({ signals: [] }) }
          : {
              publishCiMaintenanceHealth: () => {
                calls.push("health");
                if (health === "fails")
                  throw ApplicationFailure.nonRetryable(
                    "Alertmanager POST failed",
                  );
                return { firing: [], unknown: [] };
              },
            },
    });
    const workflows = await Worker.create({
      ...connection,
      taskQueue: TASK_QUEUES.WORKFLOWS,
      workflowBundle: await workflowBundleFor(path),
    });
    const workflowId = `maintenance-tick-${crypto.randomUUID()}`;
    const result = workflows.runUntil(
      repo.runUntil(
        ops.runUntil(
          environment.client.workflow.execute("runCiMaintenanceTick", {
            workflowId,
            taskQueue: TASK_QUEUES.WORKFLOWS,
          }),
        ),
      ),
    );
    return { workflowId, result };
  };
  const replay = async (workflowId: string) => {
    await Worker.runReplayHistory(
      { workflowBundle: await workflowBundleFor(workflowsPath) },
      await environment.client.workflow.getHandle(workflowId).fetchHistory(),
    );
  };
  try {
    const before = await runTick(beforePath);
    await before.result;
    expect(calls).toEqual(["wake"]);
    await replay(before.workflowId);

    calls.length = 0;
    const after = await runTick(workflowsPath);
    await after.result;
    expect(calls.toSorted()).toEqual(["health", "wake"]);
    await replay(after.workflowId);

    // An out-of-order rollout: the ops worker does not register it yet.
    calls.length = 0;
    health = "unregistered";
    const early = await runTick(workflowsPath);
    await early.result;
    expect(calls).toEqual(["wake"]);
    await replay(early.workflowId);

    // Any other failed publish fails the tick, which temporal-failure-watch reports.
    calls.length = 0;
    health = "fails";
    const failing = await runTick(workflowsPath);
    await expect(failing.result).rejects.toThrow();
    expect(calls.toSorted()).toEqual(["health", "wake"]);
  } finally {
    await environment.teardown();
  }
}, 120_000);

test("a blocked stream auto-unblocks on advancing fingerprints up to its bound, replays cleanly, and resets on manual retry", async () => {
  await withCoordinator(
    ["ci-images"],
    async ({ world, settle, coordinator, handle }) => {
      // Initial submission (ci-images-v1) fails after starting work -> blocks with fingerprint.
      expect(world.submitted).toHaveLength(1);
      expect(world.submitted[0]?.fingerprint).toBe("ci-images-v1");
      settle("failure", true);
      world.minutes += 5;
      expect(await coordinator.tick()).toMatchObject({
        pending: null,
        blocked: {
          "ci-images": {
            requestId: world.submitted[0]?.requestId,
            fingerprint: "ci-images-v1",
          },
        },
      });

      // Same fingerprint on next tick stays blocked.
      world.minutes += 5;
      await coordinator.tick();
      expect(world.submitted).toHaveLength(1);

      // Advance through 3 consecutive new fingerprints that all fail (v2, v3, v4).
      for (let attempt = 1; attempt <= 3; attempt++) {
        world.fingerprintVersion = attempt + 1;
        world.minutes += 5;
        const resubmitted = await coordinator.tick();
        expect(resubmitted).toMatchObject({
          blocked: {},
          fingerprintUnblocks: { "ci-images": attempt },
          pending: { fingerprint: `ci-images-v${String(attempt + 1)}` },
        });
        expect(world.submitted).toHaveLength(attempt + 1);
        settle("failure", true);
        world.minutes += 5;
        expect(await coordinator.tick()).toMatchObject({
          pending: null,
          blocked: {
            "ci-images": {
              fingerprint: `ci-images-v${String(attempt + 1)}`,
            },
          },
          fingerprintUnblocks: { "ci-images": attempt },
        });
      }

      // 4th new fingerprint (v5) exceeds the bound -> stays blocked for operator.
      world.fingerprintVersion = 5;
      world.minutes += 5;
      const capped = await coordinator.tick();
      expect(capped).toMatchObject({
        pending: null,
        blocked: { "ci-images": { fingerprint: "ci-images-v4" } },
        fingerprintUnblocks: { "ci-images": 3 },
      });
      expect(world.submitted).toHaveLength(4);

      // Explicit operator maintenanceRetry clears the block and restores the budget.
      const lastFailedId = world.submitted.at(-1)?.requestId;
      if (lastFailedId === undefined) throw new Error("Missing failed request");
      await handle.signal("maintenanceRetry", {
        kind: "ci-images",
        requestId: lastFailedId,
      });
      world.minutes += 5;
      const afterManual = await coordinator.tick();
      expect(afterManual).toMatchObject({
        blocked: {},
        fingerprintUnblocks: {},
        pending: { fingerprint: "ci-images-v5" },
      });
      expect(world.submitted).toHaveLength(5);
      expect(await patchMarkers(handle)).toContain(AUTO_UNBLOCK_PATCH);
    },
  );
}, 120_000);
