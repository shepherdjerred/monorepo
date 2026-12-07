import { describe, expect, test } from "vitest";
import type { WorkflowStartOptions } from "@temporalio/client";
import { ApplicationFailure } from "@temporalio/common";
import { Worker } from "@temporalio/worker";
import { z } from "zod";
import {
  IsoInstantSchema,
  RiotMatchIdSchema,
} from "@scout-for-lol/domain/identity/brands.ts";
import { LeaguePuuidSchema } from "@scout-for-lol/domain/identity/league-account.ts";
import type {
  ScoutMatchObservationInput,
  ScoutMatchPipelineStateResult,
  ScoutMatchReceiptsInput,
} from "#src/activity-contracts.ts";
import { scoutClientMatchDispatchWorkflowId } from "#src/identifiers.ts";
import {
  dispatchScoutClientMatchesSignal,
  requestClientMatchDispatchRolloverSignal,
} from "#src/signals.ts";
import {
  scoutClientMatchDispatchInputCodec,
  scoutPostMatchDiscoveryInputCodec,
  scoutPostMatchDiscoveryResultCodec,
  type ScoutClientMatchDispatchItem,
} from "#src/workflow-contracts.ts";
import {
  scoutClientMatchDispatchWorkflow,
  scoutPostMatchDiscoveryWorkflow,
} from "./index.ts";
import { SCOUT_DISPATCH_RIOT_BYPASSES_WATERMARK_PATCH } from "./client-match-dispatch.ts";
import {
  SCOUT_DISCOVERY_BATCHED_DISPATCH_PATCH,
  SCOUT_DISPATCH_EXPLICIT_ORDERING_PATCH,
} from "./shared-match-dispatch.ts";
import {
  SCOUT_DISCOVERED_HISTORY_ANCHOR_PATCH,
  SCOUT_HISTORY_DISPATCH_BACKGROUND_PATCH,
} from "./evidence/dispatch.ts";
import { SCOUT_ARCHIVE_ONLY_NO_EFFECTS_PATCH } from "./evidence/match.ts";
import {
  expectRetiredGatesReplay,
  recordedPatchMarkers,
} from "./retired-patches.test-fixtures.ts";
import {
  createScoutMatchStore,
  MATCH_ID,
  scoutMatchActivityStubs,
  type ScoutMatchStore,
} from "./match.test-fixtures.ts";
import { workflowBundleFor } from "#src/workflows/testing/test-bundle.ts";
import { useScoutWorkflowHarness } from "./workflow-harness.test-fixtures.ts";

const harness = useScoutWorkflowHarness();
const stage = "dev" as const;
const SECOND_MATCH_ID = RiotMatchIdSchema.parse("NA1_9002");
const SOURCE_PUUID = LeaguePuuidSchema.parse("s".repeat(78));
const READY_AT = IsoInstantSchema.parse("2026-09-13T08:00:00.000Z");
const POLL_OWNER = IsoInstantSchema.parse("2026-09-13T07:59:00.000Z");

type RoutedActivityHooks = {
  readonly beforeCommit?: (
    input: ScoutMatchObservationInput,
  ) => void | Promise<void>;
  readonly onFanOut?: (riotMatchId: string) => void;
  readonly onRead?: (riotMatchId: string) => void | Promise<void>;
  readonly legacyCompleted?: (
    riotMatchId: string,
  ) => boolean | Promise<boolean>;
  readonly readResult?: (
    riotMatchId: string,
  ) => ScoutMatchPipelineStateResult | undefined;
  readonly onTerminalReceipt?: (riotMatchId: string) => void | Promise<void>;
};

function routedMatchActivities(
  firstStore: ScoutMatchStore,
  secondStore: ScoutMatchStore,
  hooks: RoutedActivityHooks = {},
) {
  const first = scoutMatchActivityStubs(firstStore);
  const second = scoutMatchActivityStubs(secondStore);
  const activitiesFor = (riotMatchId: string) =>
    riotMatchId === MATCH_ID ? first : second;
  return {
    readMatchPipelineState: async (input: { riotMatchId: string }) => {
      await hooks.onRead?.(input.riotMatchId);
      return (
        hooks.readResult?.(input.riotMatchId) ??
        activitiesFor(input.riotMatchId).readMatchPipelineState()
      );
    },
    readLegacyMatchCompletionV2: async (input: { riotMatchId: string }) => ({
      completed: (await hooks.legacyCompleted?.(input.riotMatchId)) ?? false,
    }),
    archiveMatchArtifacts: (input: { riotMatchId: string }) =>
      activitiesFor(input.riotMatchId).archiveMatchArtifacts(),
    prepareMatchEvidence: (input: { riotMatchId: string }) =>
      activitiesFor(input.riotMatchId).prepareMatchEvidence(),
    queueHistoryMatch: async () => {
      return;
    },
    commitMatchObservation: async (input: ScoutMatchObservationInput) => {
      await hooks.beforeCommit?.(input);
      return activitiesFor(input.riotMatchId).commitMatchObservation(input);
    },
    settleMatchMarkets: (input: { riotMatchId: string }) =>
      activitiesFor(input.riotMatchId).settleMatchMarkets(),
    applyMatchProgression: (input: { riotMatchId: string }) =>
      activitiesFor(input.riotMatchId).applyMatchProgression(),
    finalizeTournamentResult: (input: { riotMatchId: string }) =>
      activitiesFor(input.riotMatchId).finalizeTournamentResult(),
    recordMatchReceipts: (input: ScoutMatchReceiptsInput) =>
      activitiesFor(input.riotMatchId).recordMatchReceipts(input),
    recordClientMatchTerminal: async (input: { riotMatchId: string }) => {
      await hooks.onTerminalReceipt?.(input.riotMatchId);
      return { outcome: "applied" } as const;
    },
    mintPostmatchNotificationIntents: (input: { riotMatchId: string }) =>
      activitiesFor(input.riotMatchId).mintPostmatchNotificationIntents(),
    advanceMatchCursor: (input: { riotMatchId: string }) =>
      activitiesFor(input.riotMatchId).advanceMatchCursor(),
    planMatchFanOut: (input: { riotMatchId: string }) => {
      hooks.onFanOut?.(input.riotMatchId);
      return { notificationIntentKeys: [], lakeProjection: false };
    },
  };
}

function dispatchItem(
  riotMatchId: typeof MATCH_ID,
  gameEndTimestamp: number,
  readyAt = READY_AT,
): ScoutClientMatchDispatchItem {
  return {
    riotMatchId,
    sourcePuuid: SOURCE_PUUID,
    deliveryMode: "live",
    gameEndTimestamp,
    readyAt,
    completionTargets: [],
  };
}

function terminalFailureActivities(
  log: string[],
  onSecondFanOut: () => void,
  onTerminalReceipt: NonNullable<RoutedActivityHooks["onTerminalReceipt"]>,
) {
  return routedMatchActivities(
    createScoutMatchStore(),
    createScoutMatchStore(),
    {
      beforeCommit: (input) => {
        log.push(`${input.riotMatchId}:commit`);
        if (input.riotMatchId === MATCH_ID) {
          throw ApplicationFailure.nonRetryable(
            "conflicting client evidence",
            "ScoutClientObservationConflict",
          );
        }
      },
      onFanOut: (riotMatchId) => {
        log.push(`${riotMatchId}:fan-out`);
        if (riotMatchId === SECOND_MATCH_ID) onSecondFanOut();
      },
      onTerminalReceipt,
    },
  );
}

async function startDispatcher(workflowId: string) {
  return await harness
    .client()
    .workflow.start(scoutClientMatchDispatchWorkflow, {
      taskQueue: "scout-dev",
      workflowId,
      args: [
        scoutClientMatchDispatchInputCodec.serialize({
          stage,
          pending: [],
          lateArrivals: [],
          orderingWatermark: null,
        }),
      ],
    });
}

/**
 * Stop the never-returning dispatcher once a test has observed what it needs.
 *
 * The dispatcher only closes on its own by timing out: the time-skipping
 * server gives it the default ten-year execution timeout, and while a test
 * awaits a discovery's result time skipping is unlocked, so an idle
 * environment can jump straight to that deadline before the result returns.
 * Whether it does is a race, so the latest run is either still RUNNING or
 * already TIMED_OUT, and terminating a closed run throws
 * `WorkflowNotFoundError`. Time stays locked between these two calls, so the
 * status read here cannot go stale before the terminate. Any other closed
 * status is a real defect and fails the test.
 */
async function terminateDispatcher(workflowId: string, reason: string) {
  const handle = harness.client().workflow.getHandle(workflowId);
  const { status } = await handle.describe();
  if (status.name === "RUNNING") {
    await handle.terminate(reason);
    return;
  }
  expect(status.name).toBe("TIMED_OUT");
}

describe("safe dispatcher rollover", () => {
  test("rolls over an idle dispatcher without waiting for history growth", async () => {
    await harness.startWorkers(
      routedMatchActivities(createScoutMatchStore(), createScoutMatchStore()),
    );
    const workflowId = "client-match-dispatch-idle-rollover";
    const handle = await startDispatcher(workflowId);
    const firstRunId = handle.firstExecutionRunId;
    await handle.signal(requestClientMatchDispatchRolloverSignal);
    await expect
      .poll(
        async () => {
          const description = await handle.describe();
          return description.runId;
        },
        { timeout: 15_000 },
      )
      .not.toBe(firstRunId);
    const firstRun = await harness
      .client()
      .workflow.getHandle(workflowId, firstRunId)
      .fetchHistory();
    const rollover = firstRun.events?.find(
      (event) => event.workflowExecutionContinuedAsNewEventAttributes != null,
    )?.workflowExecutionContinuedAsNewEventAttributes;
    expect(rollover?.workflowType?.name).toBe(
      "scoutClientMatchDispatchWorkflow",
    );
    await terminateDispatcher(workflowId, "test observed a safe idle rollover");
  }, 90_000);

  test("finishes an in-flight child before rolling over its pending queue", async () => {
    const started = Promise.withResolvers<true>();
    const release = Promise.withResolvers<true>();
    const completed = Promise.withResolvers<true>();
    const log: string[] = [];
    await harness.startWorkers(
      routedMatchActivities(createScoutMatchStore(), createScoutMatchStore(), {
        beforeCommit: async (input) => {
          if (input.riotMatchId === MATCH_ID) {
            started.resolve(true);
            await release.promise;
          }
        },
        onFanOut: (matchId) => {
          log.push(matchId);
          if (matchId === SECOND_MATCH_ID) completed.resolve(true);
        },
      }),
    );
    const workflowId = "client-match-dispatch-busy-rollover";
    const handle = await startDispatcher(workflowId);
    await handle.signal(dispatchScoutClientMatchesSignal, [
      dispatchItem(MATCH_ID, 1),
      dispatchItem(SECOND_MATCH_ID, 2),
    ]);
    await started.promise;
    await handle.signal(requestClientMatchDispatchRolloverSignal);
    const beforeRelease = await handle.describe();
    expect(beforeRelease.runId).toBe(handle.firstExecutionRunId);
    release.resolve(true);
    await completed.promise;
    const afterRelease = await handle.describe();
    expect(afterRelease.runId).not.toBe(handle.firstExecutionRunId);
    expect(log).toEqual([MATCH_ID, SECOND_MATCH_ID]);
    const firstRun = await harness
      .client()
      .workflow.getHandle(workflowId, handle.firstExecutionRunId)
      .fetchHistory();
    const rollover = firstRun.events?.find(
      (event) => event.workflowExecutionContinuedAsNewEventAttributes != null,
    )?.workflowExecutionContinuedAsNewEventAttributes;
    const payload = rollover?.input?.payloads?.[0]?.data;
    if (payload === undefined || payload === null)
      throw new Error("Expected a Continue-As-New input");
    const continuedInput = scoutClientMatchDispatchInputCodec.parse(
      JSON.parse(Buffer.from(payload).toString("utf8")),
    );
    expect(continuedInput.pending.map((item) => item.riotMatchId)).toEqual([
      SECOND_MATCH_ID,
    ]);
    expect(continuedInput.orderingWatermark?.riotMatchId).toBe(MATCH_ID);
    await terminateDispatcher(
      workflowId,
      "test observed pending work preserved",
    );
  }, 90_000);
});

describe("the shared V2 match dispatcher", () => {
  test("processes signaled matches serially in completion order", async () => {
    const log: string[] = [];
    const completed = Promise.withResolvers<true>();
    await harness.startWorkers({
      ...routedMatchActivities(
        createScoutMatchStore(),
        createScoutMatchStore(),
        {
          onRead: (riotMatchId) => {
            log.push(`${riotMatchId}:read`);
          },
          onFanOut: (riotMatchId) => {
            log.push(`${riotMatchId}:fan-out`);
            if (riotMatchId === SECOND_MATCH_ID) completed.resolve(true);
          },
        },
      ),
    });
    const workflowId = "client-match-dispatch-serial";
    const handle = await startDispatcher(workflowId);

    await handle.signal(dispatchScoutClientMatchesSignal, [
      // Deliberately reversed: completion time, not signal order, wins.
      dispatchItem(SECOND_MATCH_ID, 2),
      dispatchItem(MATCH_ID, 1),
    ]);
    await completed.promise;
    await terminateDispatcher(
      workflowId,
      "test observed both serialized children",
    );

    expect(log).toEqual([
      `${MATCH_ID}:read`,
      `${MATCH_ID}:read`,
      `${MATCH_ID}:fan-out`,
      `${SECOND_MATCH_ID}:read`,
      `${SECOND_MATCH_ID}:read`,
      `${SECOND_MATCH_ID}:fan-out`,
    ]);
  }, 90_000);

  test("serializes Riot discovery behind an earlier client match", async () => {
    const firstCommit = Promise.withResolvers<true>();
    const releaseFirst = Promise.withResolvers<true>();
    const secondFanOut = Promise.withResolvers<true>();
    const discoveryCalled = Promise.withResolvers<true>();
    const log: string[] = [];
    await harness.startWorkers({
      ...routedMatchActivities(
        createScoutMatchStore(),
        createScoutMatchStore(),
        {
          beforeCommit: async (input) => {
            log.push(`${input.riotMatchId}:commit`);
            if (input.riotMatchId === MATCH_ID) {
              firstCommit.resolve(true);
              await releaseFirst.promise;
            }
          },
          onFanOut: (riotMatchId) => {
            log.push(`${riotMatchId}:fan-out`);
            if (riotMatchId === SECOND_MATCH_ID) secondFanOut.resolve(true);
          },
        },
      ),
      discoverPostMatchIds: () => {
        discoveryCalled.resolve(true);
        return {
          outcome: "scanned",
          riotMatchIds: [SECOND_MATCH_ID],
          matches: [
            {
              riotMatchId: SECOND_MATCH_ID,
              sourcePuuid: SOURCE_PUUID,
              deliveryMode: "live",
              gameEndTimestamp: 2,
            },
          ],
          complete: true,
          pollOwner: POLL_OWNER,
        };
      },
      runPostMatchMaintenance: () => log.push("maintenance"),
    });
    const dispatcherId = scoutClientMatchDispatchWorkflowId(stage);
    const dispatcher = await startDispatcher(dispatcherId);
    await dispatcher.signal(dispatchScoutClientMatchesSignal, [
      dispatchItem(MATCH_ID, 1),
    ]);
    await firstCommit.promise;

    const discovery = harness
      .client()
      .workflow.execute(scoutPostMatchDiscoveryWorkflow, {
        taskQueue: "scout-dev",
        workflowId: "riot-discovery-through-shared-dispatcher",
        args: [
          scoutPostMatchDiscoveryInputCodec.serialize({
            stage,
            trigger: "schedule",
          }),
        ],
      });
    await discoveryCalled.promise;
    const overtook = await Promise.race([
      secondFanOut.promise.then(() => true),
      new Promise<false>((resolve) => setTimeout(() => resolve(false), 250)),
    ]);
    expect(overtook).toBe(false);

    releaseFirst.resolve(true);
    await expect(discovery).resolves.toEqual(
      scoutPostMatchDiscoveryResultCodec.serialize({
        status: "completed",
        discovered: 1,
        childrenStarted: 1,
        complete: true,
      }),
    );
    expect(log.indexOf(`${MATCH_ID}:fan-out`)).toBeLessThan(
      log.indexOf(`${SECOND_MATCH_ID}:commit`),
    );
    expect(log.at(-1)).toBe("maintenance");
  }, 90_000);

  test("advances after a permanently failed match", async () => {
    const secondFanOut = Promise.withResolvers<true>();
    const log: string[] = [];
    await harness.startWorkers({
      ...terminalFailureActivities(
        log,
        () => secondFanOut.resolve(true),
        (riotMatchId) => {
          log.push(`${riotMatchId}:terminal-receipt`);
        },
      ),
    });
    const workflowId = "client-match-dispatch-terminal";
    const dispatcher = await startDispatcher(workflowId);

    await dispatcher.signal(dispatchScoutClientMatchesSignal, [
      dispatchItem(MATCH_ID, 1),
      dispatchItem(SECOND_MATCH_ID, 2),
    ]);
    await secondFanOut.promise;
    await terminateDispatcher(
      workflowId,
      "test observed progress past terminal failure",
    );

    expect(log.filter((entry) => entry === `${MATCH_ID}:commit`)).toHaveLength(
      1,
    );
    expect(log).toContain(`${MATCH_ID}:terminal-receipt`);
    expect(log.indexOf(`${MATCH_ID}:terminal-receipt`)).toBeLessThan(
      log.indexOf(`${SECOND_MATCH_ID}:fan-out`),
    );
    expect(log.indexOf(`${MATCH_ID}:commit`)).toBeLessThan(
      log.indexOf(`${SECOND_MATCH_ID}:fan-out`),
    );
  }, 90_000);
});

test("preserves the queue while a terminal marker cannot be recorded", async () => {
  const secondFanOut = Promise.withResolvers<true>();
  const log: string[] = [];
  let terminalAttempts = 0;
  await harness.startWorkers({
    ...terminalFailureActivities(
      log,
      () => secondFanOut.resolve(true),
      (riotMatchId) => {
        terminalAttempts += 1;
        log.push(
          `${riotMatchId}:terminal-receipt:${terminalAttempts.toString()}`,
        );
        if (terminalAttempts === 1) {
          throw ApplicationFailure.nonRetryable(
            "realtime database unavailable",
            "TerminalMarkerUnavailableForTest",
          );
        }
      },
    ),
  });
  const workflowId = "client-match-dispatch-terminal-marker-retry";
  const dispatcher = await startDispatcher(workflowId);

  await dispatcher.signal(dispatchScoutClientMatchesSignal, [
    dispatchItem(MATCH_ID, 1),
    dispatchItem(SECOND_MATCH_ID, 2),
  ]);
  await secondFanOut.promise;
  await terminateDispatcher(
    workflowId,
    "test observed progress after terminal marker recovery",
  );

  expect(terminalAttempts).toBe(2);
  expect(log.filter((entry) => entry === `${MATCH_ID}:commit`)).toHaveLength(1);
  expect(log.indexOf(`${MATCH_ID}:terminal-receipt:2`)).toBeLessThan(
    log.indexOf(`${SECOND_MATCH_ID}:fan-out`),
  );
}, 90_000);

test("the shared dispatcher advances past a pre-observation terminal marker", async () => {
  const secondFanOut = Promise.withResolvers<true>();
  const log: string[] = [];
  await harness.startWorkers({
    ...routedMatchActivities(createScoutMatchStore(), createScoutMatchStore(), {
      readResult: (riotMatchId) =>
        riotMatchId === MATCH_ID ? { kind: "terminal" } : undefined,
      beforeCommit: (input) => {
        log.push(`${input.riotMatchId}:commit`);
      },
      onFanOut: (riotMatchId) => {
        if (riotMatchId === SECOND_MATCH_ID) secondFanOut.resolve(true);
      },
      onTerminalReceipt: (riotMatchId) => {
        log.push(`${riotMatchId}:terminal-receipt`);
      },
    }),
  });
  const workflowId = "client-match-dispatch-pre-observation-terminal";
  const dispatcher = await startDispatcher(workflowId);

  await dispatcher.signal(dispatchScoutClientMatchesSignal, [
    dispatchItem(MATCH_ID, 1),
    dispatchItem(SECOND_MATCH_ID, 2),
  ]);
  await secondFanOut.promise;
  await terminateDispatcher(
    workflowId,
    "test observed progress past pre-observation terminal marker",
  );

  expect(log).not.toContain(`${MATCH_ID}:commit`);
  expect(log).toContain(`${MATCH_ID}:terminal-receipt`);
  expect(log).toContain(`${SECOND_MATCH_ID}:commit`);
}, 90_000);

test("Riot readiness wakes a matching client item immediately", async () => {
  const processed = Promise.withResolvers<true>();
  await harness.startWorkers({
    ...routedMatchActivities(createScoutMatchStore(), createScoutMatchStore(), {
      onFanOut: (riotMatchId) => {
        if (riotMatchId === MATCH_ID) processed.resolve(true);
      },
    }),
  });
  const workflowId = "client-match-dispatch-riot-readiness";
  const dispatcher = await startDispatcher(workflowId);

  await dispatcher.signal(dispatchScoutClientMatchesSignal, [
    dispatchItem(
      MATCH_ID,
      1,
      IsoInstantSchema.parse(new Date(Date.now() + 60_000).toISOString()),
    ),
  ]);
  const processedEarly = await Promise.race([
    processed.promise.then(() => true),
    new Promise<false>((resolve) => setTimeout(() => resolve(false), 250)),
  ]);
  expect(processedEarly).toBe(false);

  await dispatcher.signal(dispatchScoutClientMatchesSignal, [
    dispatchItem(MATCH_ID, 1, IsoInstantSchema.parse(new Date().toISOString())),
  ]);
  await processed.promise;
  await terminateDispatcher(workflowId, "test observed Riot readiness wake-up");
}, 90_000);

test("the shared dispatcher waits for authoritative legacy completion", async () => {
  const legacyStore = createScoutMatchStore();
  legacyStore.observed = true;
  legacyStore.owner = { kind: "legacy-v1" };
  const legacyWaiting = Promise.withResolvers<true>();
  const releaseLegacyRead = Promise.withResolvers<true>();
  const secondFanOut = Promise.withResolvers<true>();
  const log: string[] = [];
  let legacyReads = 0;
  let legacyCompleted = false;
  await harness.startWorkers({
    ...routedMatchActivities(legacyStore, createScoutMatchStore(), {
      legacyCompleted: () => legacyCompleted,
      onRead: async (riotMatchId) => {
        log.push(`${riotMatchId}:read`);
        if (riotMatchId !== MATCH_ID) return;
        legacyReads += 1;
        if (legacyReads === 1) {
          legacyWaiting.resolve(true);
          return;
        }
        await releaseLegacyRead.promise;
      },
      onFanOut: (riotMatchId) => {
        log.push(`${riotMatchId}:fan-out`);
        if (riotMatchId === SECOND_MATCH_ID) secondFanOut.resolve(true);
      },
    }),
  });
  const workflowId = "client-match-dispatch-legacy-drain";
  const dispatcher = await startDispatcher(workflowId);

  await dispatcher.signal(dispatchScoutClientMatchesSignal, [
    dispatchItem(MATCH_ID, 1),
    dispatchItem(SECOND_MATCH_ID, 2),
  ]);
  await legacyWaiting.promise;
  const overtook = await Promise.race([
    secondFanOut.promise.then(() => true),
    new Promise<false>((resolve) => setTimeout(() => resolve(false), 250)),
  ]);
  expect(overtook).toBe(false);

  // No fail-open receipt or cursor-association fact is required. The owning
  // legacy execution is the strict marker that all of those effects returned.
  legacyCompleted = true;
  releaseLegacyRead.resolve(true);
  await secondFanOut.promise;
  await terminateDispatcher(workflowId, "test observed legacy drain ordering");

  expect(log).not.toContain(`${MATCH_ID}:fan-out`);
  expect(legacyStore.calls).not.toContain("archiveMatchArtifacts");
  expect(legacyStore.calls).not.toContain("commitMatchObservation");
  expect(log.indexOf(`${MATCH_ID}:read`)).toBeLessThan(
    log.indexOf(`${SECOND_MATCH_ID}:fan-out`),
  );
}, 90_000);

test("the shared dispatcher advances past a legacy match the backend reports finished", async () => {
  // The backend answers every legacy-v1 match complete now that v1 is gone,
  // whatever its execution's terminal status was, so the serialized
  // dispatcher never waits on a run that can no longer finish.
  const legacyStore = createScoutMatchStore();
  legacyStore.observed = true;
  legacyStore.owner = { kind: "legacy-v1" };
  const secondFanOut = Promise.withResolvers<true>();
  const log: string[] = [];
  await harness.startWorkers({
    ...routedMatchActivities(legacyStore, createScoutMatchStore(), {
      legacyCompleted: () => true,
      onFanOut: (riotMatchId) => {
        log.push(`${riotMatchId}:fan-out`);
        if (riotMatchId === SECOND_MATCH_ID) secondFanOut.resolve(true);
      },
    }),
  });
  const workflowId = "client-match-dispatch-legacy-finished";
  await startDispatcher(workflowId);
  const dispatcher = harness.client().workflow.getHandle(workflowId);

  await dispatcher.signal(dispatchScoutClientMatchesSignal, [
    dispatchItem(MATCH_ID, 1),
    dispatchItem(SECOND_MATCH_ID, 2),
  ]);
  await secondFanOut.promise;
  await terminateDispatcher(
    workflowId,
    "test observed the legacy match skipped",
  );

  expect(log).toEqual([`${SECOND_MATCH_ID}:fan-out`]);
  expect(legacyStore.calls).not.toContain("commitMatchObservation");
}, 90_000);

test("keeps the active frontier monotonic when mixed evidence has an earlier timestamp", async () => {
  const olderStore = createScoutMatchStore();
  const newerStore = createScoutMatchStore();
  const newerCommitStarted = Promise.withResolvers<true>();
  const releaseNewerCommit = Promise.withResolvers<true>();
  const lateReviewRecorded = Promise.withResolvers<true>();
  const olderCommitStarted = Promise.withResolvers<true>();
  const log: string[] = [];
  await harness.startWorkers({
    ...routedMatchActivities(olderStore, newerStore, {
      beforeCommit: async (input) => {
        log.push(`${input.riotMatchId}:commit`);
        if (input.riotMatchId === MATCH_ID) olderCommitStarted.resolve(true);
        if (input.riotMatchId === SECOND_MATCH_ID) {
          newerCommitStarted.resolve(true);
          await releaseNewerCommit.promise;
        }
      },
      onTerminalReceipt: (riotMatchId) => {
        log.push(`${riotMatchId}:terminal-receipt`);
        if (riotMatchId === MATCH_ID) lateReviewRecorded.resolve(true);
      },
    }),
  });
  const workflowId = "client-match-dispatch-late-offline-review";
  const dispatcher = await startDispatcher(workflowId);

  await dispatcher.signal(dispatchScoutClientMatchesSignal, [
    dispatchItem(SECOND_MATCH_ID, 2),
  ]);
  await newerCommitStarted.promise;
  await dispatcher.signal(dispatchScoutClientMatchesSignal, [
    // A second source disagrees about the active match's end time. This must
    // not lower the frontier and admit the distinct match ending in between.
    dispatchItem(SECOND_MATCH_ID, 0),
    dispatchItem(MATCH_ID, 1),
  ]);
  releaseNewerCommit.resolve(true);
  const disposition = await Promise.race([
    lateReviewRecorded.promise.then(() => "review" as const),
    olderCommitStarted.promise.then(() => "processed" as const),
  ]);
  await terminateDispatcher(workflowId, "test observed late-arrival review");

  expect(disposition).toBe("review");
  expect(newerStore.calls).toContain("commitMatchObservation");
  expect(olderStore.calls).not.toContain("commitMatchObservation");
  expect(olderStore.calls).not.toContain("settleMatchMarkets");
  expect(log).toContain(`${MATCH_ID}:terminal-receipt`);
}, 90_000);

function discoveredMatch(
  riotMatchId: typeof MATCH_ID,
  gameEndTimestamp: number,
) {
  return {
    riotMatchId,
    sourcePuuid: SOURCE_PUUID,
    deliveryMode: "live" as const,
    gameEndTimestamp,
  };
}

function discoveryStartOptions(
  workflowId: string,
): WorkflowStartOptions<typeof scoutPostMatchDiscoveryWorkflow> {
  return {
    taskQueue: "scout-dev",
    workflowId,
    args: [
      scoutPostMatchDiscoveryInputCodec.serialize({
        stage,
        trigger: "schedule",
      }),
    ],
  };
}

async function runDiscovery(workflowId: string) {
  return await harness
    .client()
    .workflow.execute(
      scoutPostMatchDiscoveryWorkflow,
      discoveryStartOptions(workflowId),
    );
}

/**
 * Starts a discovery without awaiting its result. The time-skipping test
 * server only skips time while a client awaits a result, so a test that holds
 * an Activity open must not await one until it releases it; otherwise the
 * held Activity's start-to-close timeout elapses in skipped time.
 */
async function startDiscovery(workflowId: string) {
  return await harness
    .client()
    .workflow.start(
      scoutPostMatchDiscoveryWorkflow,
      discoveryStartOptions(workflowId),
    );
}

/**
 * A discovery Activity that serves one page per scan, repeating the last, and
 * counts the scans it served.
 */
function pagedDiscovery(
  pages: readonly (readonly ReturnType<typeof discoveredMatch>[])[],
) {
  const served = { scans: 0 };
  return {
    served,
    discoverPostMatchIds: () => {
      const matches = pages[Math.min(served.scans, pages.length - 1)] ?? [];
      served.scans += 1;
      return {
        outcome: "scanned",
        riotMatchIds: matches.map((match) => match.riotMatchId),
        matches,
        complete: true,
        pollOwner: POLL_OWNER,
      };
    },
  };
}

function oversizedDiscoveryMatches() {
  return [
    ...Array.from({ length: 107 }, (_, index) =>
      discoveredMatch(
        RiotMatchIdSchema.parse(`NA1_${String(10_000 + index)}`),
        index + 1,
      ),
    ),
    discoveredMatch(MATCH_ID, 108),
  ];
}

test("drains a recorded 108-item signal in completion order without repeating completed matches", async () => {
  const matches = oversizedDiscoveryMatches();
  const read: string[] = [];
  const fresh = createScoutMatchStore();
  const finished = Promise.withResolvers<true>();
  await harness.startWorkers(
    routedMatchActivities(
      fresh,
      createScoutMatchStore({ observed: true, owner: { kind: "legacy-v1" } }),
      {
        legacyCompleted: () => true,
        onRead: (riotMatchId) => {
          read.push(riotMatchId);
        },
        onFanOut: () => {
          finished.resolve(true);
        },
      },
    ),
  );
  const dispatcher = await startDispatcher(
    "dispatcher-recorded-oversized-signal",
  );
  await dispatcher.signal(
    dispatchScoutClientMatchesSignal,
    matches
      .map((match) => dispatchItem(match.riotMatchId, match.gameEndTimestamp))
      .reverse(),
  );
  await finished.promise;
  await terminateDispatcher(
    dispatcher.workflowId,
    "observed the full recorded batch",
  );

  expect([...new Set(read)]).toEqual(matches.map((match) => match.riotMatchId));
  expect(
    fresh.calls.filter((call) => call === "commitMatchObservation"),
  ).toHaveLength(1);
}, 120_000);

test("chunks a 108-match discovery and waits for every acknowledgement before maintenance", async () => {
  const matches = oversizedDiscoveryMatches();
  const read: string[] = [];
  const fresh = createScoutMatchStore();
  const maintenance: number[] = [];
  await harness.startWorkers({
    ...routedMatchActivities(
      fresh,
      createScoutMatchStore({ observed: true, owner: { kind: "legacy-v1" } }),
      {
        legacyCompleted: () => true,
        onRead: (riotMatchId) => {
          read.push(riotMatchId);
        },
      },
    ),
    discoverPostMatchIds: pagedDiscovery([matches.toReversed()])
      .discoverPostMatchIds,
    runPostMatchMaintenance: () => {
      maintenance.push(new Set(read).size);
    },
  });
  const discoveryId = "discovery-oversized-batch";
  await expect(runDiscovery(discoveryId)).resolves.toEqual(
    scoutPostMatchDiscoveryResultCodec.serialize({
      status: "completed",
      discovered: 108,
      childrenStarted: 1,
      complete: true,
    }),
  );
  const dispatcherId = scoutClientMatchDispatchWorkflowId(stage);
  const dispatcherHistory = await harness
    .client()
    .workflow.getHandle(dispatcherId)
    .fetchHistory();
  const discoveryHistory = await harness
    .client()
    .workflow.getHandle(discoveryId)
    .fetchHistory();
  await terminateDispatcher(
    dispatcherId,
    "observed all discovery acknowledgements",
  );

  const signalSizes = (dispatcherHistory.events ?? []).flatMap((event) => {
    const signal = event.workflowExecutionSignaledEventAttributes;
    return signal?.signalName === dispatchScoutClientMatchesSignal.name
      ? (signal.input?.payloads ?? []).map(
          (payload) =>
            z
              .array(z.unknown())
              .parse(
                JSON.parse(
                  new TextDecoder().decode(payload.data ?? new Uint8Array()),
                ),
              ).length,
        )
      : [];
  });
  expect(signalSizes).toEqual([100, 8]);
  expect([...new Set(read)]).toEqual(matches.map((match) => match.riotMatchId));
  expect(maintenance).toEqual([108]);
  expect(
    fresh.calls.filter((call) => call === "commitMatchObservation"),
  ).toHaveLength(1);

  // Every dispatched item states its ordering assurance.
  expect(
    (dispatcherHistory.events ?? []).flatMap((event) => {
      const signal = event.workflowExecutionSignaledEventAttributes;
      return signal?.signalName === dispatchScoutClientMatchesSignal.name
        ? (signal.input?.payloads ?? []).flatMap((payload) =>
            z
              .array(z.object({ orderingAssured: z.boolean().optional() }))
              .parse(
                JSON.parse(
                  new TextDecoder().decode(payload.data ?? new Uint8Array()),
                ),
              )
              .map((item) => item.orderingAssured),
          )
        : [];
    }),
  ).toEqual(matches.map(() => true));
  // A non-beta dispatcher never evaluated the beta-only gates.
  expect(
    recordedPatchMarkers(dispatcherHistory, [
      SCOUT_HISTORY_DISPATCH_BACKGROUND_PATCH,
      SCOUT_DISCOVERED_HISTORY_ANCHOR_PATCH,
      SCOUT_ARCHIVE_ONLY_NO_EFFECTS_PATCH,
    ]),
  ).toEqual({});

  // The retired gates' markers are still recorded, deprecated, and a history
  // the gated release recorded replays through them.
  await expectRetiredGatesReplay(
    discoveryHistory,
    [
      SCOUT_DISPATCH_EXPLICIT_ORDERING_PATCH,
      SCOUT_DISCOVERY_BATCHED_DISPATCH_PATCH,
    ],
    discoveryId,
  );
}, 120_000);

test("a rediscovered, already-processed match does not hold back the matches after it", async () => {
  // The prod shape: an account whose cursor did not move past a match its
  // completed child already processed rediscovers that match at the head of
  // every page. Its deterministic child ID is taken for good, so a discovery
  // that stops at the first refused start never reaches anything newer.
  const log: string[] = [];
  const firstStore = createScoutMatchStore();
  await harness.startWorkers({
    ...routedMatchActivities(firstStore, createScoutMatchStore(), {
      beforeCommit: (input) => {
        log.push(`${input.riotMatchId}:commit`);
      },
      onFanOut: (riotMatchId) => {
        log.push(`${riotMatchId}:fan-out`);
      },
    }),
    discoverPostMatchIds: pagedDiscovery([
      [discoveredMatch(MATCH_ID, 1)],
      [discoveredMatch(MATCH_ID, 1), discoveredMatch(SECOND_MATCH_ID, 2)],
    ]).discoverPostMatchIds,
    runPostMatchMaintenance: () => log.push("maintenance"),
  });

  await expect(runDiscovery("discovery-first-sighting")).resolves.toEqual(
    scoutPostMatchDiscoveryResultCodec.serialize({
      status: "completed",
      discovered: 1,
      childrenStarted: 1,
      complete: true,
    }),
  );
  await expect(runDiscovery("discovery-rediscovery")).resolves.toEqual(
    scoutPostMatchDiscoveryResultCodec.serialize({
      status: "completed",
      discovered: 2,
      childrenStarted: 1,
      complete: true,
    }),
  );
  await terminateDispatcher(
    scoutClientMatchDispatchWorkflowId(stage),
    "test observed both discovery runs",
  );

  expect(log.filter((entry) => entry === `${MATCH_ID}:commit`)).toHaveLength(1);
  expect(log).toContain(`${SECOND_MATCH_ID}:fan-out`);
  expect(log.filter((entry) => entry === "maintenance")).toHaveLength(2);
}, 90_000);

test("processes an older Riot match another account's poll delivered after a newer one", async () => {
  // The prod shape: discovery polls a rotating subset of accounts, and each
  // account's cursor is its own. One run hands over account A's newer match;
  // while it is being processed the next run's page carries account B's older
  // match. Refusing it as a late arrival never advanced B's cursor, failed
  // every later run, and lost the match once B played again.
  const otherPuuid = LeaguePuuidSchema.parse("t".repeat(78));
  const log: string[] = [];
  const olderStore = createScoutMatchStore();
  const newerStore = createScoutMatchStore();
  const newerCommitStarted = Promise.withResolvers<true>();
  const releaseNewerCommit = Promise.withResolvers<true>();
  const discovery = pagedDiscovery([
    [discoveredMatch(SECOND_MATCH_ID, 2)],
    [{ ...discoveredMatch(MATCH_ID, 1), sourcePuuid: otherPuuid }],
  ]);
  await harness.startWorkers({
    ...routedMatchActivities(olderStore, newerStore, {
      beforeCommit: async (input) => {
        log.push(`${input.riotMatchId}:commit`);
        if (input.riotMatchId === SECOND_MATCH_ID) {
          newerCommitStarted.resolve(true);
          await releaseNewerCommit.promise;
        }
      },
      onTerminalReceipt: (riotMatchId) => {
        log.push(`${riotMatchId}:terminal-receipt`);
      },
    }),
    discoverPostMatchIds: discovery.discoverPostMatchIds,
    runPostMatchMaintenance: (input: { settleDareV2Deadlines: boolean }) => {
      log.push(`maintenance:settle=${String(input.settleDareV2Deadlines)}`);
    },
  });

  const dispatcherId = scoutClientMatchDispatchWorkflowId(stage);
  const dispatcher = harness.client().workflow.getHandle(dispatcherId);
  // Started, not executed: nothing awaits a result while the newer commit is
  // held, so the test server cannot skip past its start-to-close timeout.
  const newer = await startDiscovery("discovery-newer-account");
  await newerCommitStarted.promise;
  const older = await startDiscovery("discovery-older-account");
  // Hold the newer match until the older one has been signalled, so the
  // dispatcher sees it behind a frontier that is already past it.
  for (;;) {
    const recorded = await dispatcher.fetchHistory();
    const signals = (recorded.events ?? []).filter(
      (event) => event.workflowExecutionSignaledEventAttributes != null,
    );
    if (signals.length >= 2) break;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  releaseNewerCommit.resolve(true);

  const completed = scoutPostMatchDiscoveryResultCodec.serialize({
    status: "completed",
    discovered: 1,
    childrenStarted: 1,
    complete: true,
  });
  await expect(newer.result()).resolves.toEqual(completed);
  await expect(older.result()).resolves.toEqual(completed);
  const history = await dispatcher.fetchHistory();
  await terminateDispatcher(dispatcherId, "test observed both discoveries");

  expect(discovery.served.scans).toBe(2);
  expect(log).not.toContain(`${MATCH_ID}:terminal-receipt`);
  expect(olderStore.calls).toContain("commitMatchObservation");
  expect(olderStore.calls).toContain("advanceMatchCursor");
  expect(log.filter((entry) => entry.startsWith("maintenance"))).toEqual([
    "maintenance:settle=true",
    "maintenance:settle=true",
  ]);

  // Replay safety. The recorded history carries the retired gate's marker,
  // deprecated, exactly where the gate recorded it, and a history the gated
  // release recorded replays through it.
  await expectRetiredGatesReplay(
    history,
    [SCOUT_DISPATCH_RIOT_BYPASSES_WATERMARK_PATCH],
    dispatcherId,
  );
}, 120_000);

test("processes a queued client late arrival once Riot discovers it too", async () => {
  // A client-only offline sighting sorts behind the frontier and is queued for
  // review. Before its marker is written, Riot discovers the same match. Riot
  // vouches for it, so it is processed in order instead of refused.
  const olderStore = createScoutMatchStore();
  const newerStore = createScoutMatchStore();
  const newerCommitStarted = Promise.withResolvers<true>();
  const releaseNewerCommit = Promise.withResolvers<true>();
  const olderFanOut = Promise.withResolvers<true>();
  const log: string[] = [];
  await harness.startWorkers({
    ...routedMatchActivities(olderStore, newerStore, {
      beforeCommit: async (input) => {
        if (input.riotMatchId === SECOND_MATCH_ID) {
          newerCommitStarted.resolve(true);
          await releaseNewerCommit.promise;
        }
      },
      onFanOut: (riotMatchId) => {
        if (riotMatchId === MATCH_ID) olderFanOut.resolve(true);
      },
      onTerminalReceipt: (riotMatchId) => {
        log.push(`${riotMatchId}:terminal-receipt`);
      },
    }),
  });
  const workflowId = "client-match-dispatch-late-then-riot";
  const dispatcher = await startDispatcher(workflowId);

  await dispatcher.signal(dispatchScoutClientMatchesSignal, [
    dispatchItem(SECOND_MATCH_ID, 2),
  ]);
  await newerCommitStarted.promise;
  await dispatcher.signal(dispatchScoutClientMatchesSignal, [
    dispatchItem(MATCH_ID, 1),
    {
      ...dispatchItem(MATCH_ID, 1),
      completionTargets: [{ workflowId: "riot-discovery", runId: "run-1" }],
    },
  ]);
  releaseNewerCommit.resolve(true);
  await olderFanOut.promise;
  await terminateDispatcher(workflowId, "test observed the promoted match");

  expect(olderStore.calls).toContain("commitMatchObservation");
  expect(log).not.toContain(`${MATCH_ID}:terminal-receipt`);
}, 90_000);

/** `scout-client-end-of-game-deadline-seconds`' default, as `readyAt` carries it. */
const END_OF_GAME_DEADLINE_MS = 360_000;

/** An end-of-game-only game's dispatch: ready when its record may freeze. */
function endOfGameItem(): ScoutClientMatchDispatchItem {
  return dispatchItem(
    MATCH_ID,
    1,
    IsoInstantSchema.parse(
      new Date(Date.now() + END_OF_GAME_DEADLINE_MS).toISOString(),
    ),
  );
}

/** Record each match core's observation commits, and resolve on its fan-out. */
function countingActivities() {
  const commits: string[] = [];
  const processed = Promise.withResolvers<true>();
  const activities = routedMatchActivities(
    createScoutMatchStore(),
    createScoutMatchStore(),
    {
      beforeCommit: (input) => {
        commits.push(input.riotMatchId);
      },
      onFanOut: (riotMatchId) => {
        if (riotMatchId === MATCH_ID) processed.resolve(true);
      },
    },
  );
  return { activities, commits, processed: processed.promise };
}

describe("an end-of-game-only game", () => {
  const workflowsPath = new URL("index.ts", import.meta.url).pathname;

  test("starts at its deadline, carried in readyAt, and the history replays", async () => {
    const { activities, commits, processed } = countingActivities();
    await harness.startWorkers(activities);
    const workflowId = "client-match-dispatch-end-of-game-deadline";
    const dispatcher = await startDispatcher(workflowId);

    await dispatcher.signal(dispatchScoutClientMatchesSignal, [
      endOfGameItem(),
    ]);
    const processedEarly = await Promise.race([
      processed.then(() => true),
      new Promise<false>((resolve) => setTimeout(() => resolve(false), 250)),
    ]);
    expect(processedEarly).toBe(false);

    await harness.sleep(END_OF_GAME_DEADLINE_MS);
    await processed;
    const history = await dispatcher.fetchHistory();
    await terminateDispatcher(workflowId, "test observed the deadline start");

    expect(commits).toEqual([MATCH_ID]);
    // No Workflow command changed for this: the history replays as recorded.
    await Worker.runReplayHistory(
      { workflowBundle: await workflowBundleFor(workflowsPath) },
      history,
      workflowId,
    );
  }, 90_000);

  test("a history bundle before the deadline starts the game once, and the history replays", async () => {
    const { activities, commits, processed } = countingActivities();
    await harness.startWorkers(activities);
    const workflowId = "client-match-dispatch-end-of-game-then-bundle";
    const dispatcher = await startDispatcher(workflowId);

    await dispatcher.signal(dispatchScoutClientMatchesSignal, [
      endOfGameItem(),
    ]);
    // The bundle's dispatch for the same game, ready at once (a queue Riot
    // never publishes): it merges onto the waiting item and wakes it.
    await dispatcher.signal(dispatchScoutClientMatchesSignal, [
      dispatchItem(
        MATCH_ID,
        1,
        IsoInstantSchema.parse(new Date().toISOString()),
      ),
    ]);
    await processed;
    // A late re-signal of the end-of-game item finds the game already done.
    await dispatcher.signal(dispatchScoutClientMatchesSignal, [
      endOfGameItem(),
    ]);
    await harness.sleep(END_OF_GAME_DEADLINE_MS);
    const history = await dispatcher.fetchHistory();
    await terminateDispatcher(workflowId, "test observed one start");

    expect(commits).toEqual([MATCH_ID]);
    await Worker.runReplayHistory(
      { workflowBundle: await workflowBundleFor(workflowsPath) },
      history,
      workflowId,
    );
  }, 90_000);
});
