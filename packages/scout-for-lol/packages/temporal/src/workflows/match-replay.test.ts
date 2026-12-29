import { expect, test } from "vitest";
import type { WorkflowHandle } from "@temporalio/client";
import {
  IsoInstantSchema,
  RiotMatchIdSchema,
} from "@scout-for-lol/domain/identity/brands.ts";
import { LeaguePuuidSchema } from "@scout-for-lol/domain/identity/league-account.ts";
import {
  scoutMatchProcessingInputCodec,
  scoutPostMatchDiscoveryInputCodec,
  scoutPrematchDiscoveryInputCodec,
  scoutPrematchGameInputCodec,
} from "#src/workflow-contracts.ts";
import {
  scoutMatchProcessingWorkflow,
  scoutPostMatchDiscoveryWorkflow,
  scoutPrematchDiscoveryWorkflow,
  scoutPrematchGameWorkflow,
} from "./index.ts";
import {
  createScoutMatchStore,
  scoutMatchActivityStubs,
  MATCH_ID,
} from "./match.test-fixtures.ts";
import {
  replayRecordedHistory,
  useScoutWorkflowHarness,
} from "./workflow-harness.test-fixtures.ts";
import {
  createScoutPrematchStore,
  GAME_REF,
  scoutPrematchActivityStubs,
  scoutPrematchBackgroundStubs,
} from "./prematch.test-fixtures.ts";

/** This Workflow family, replayed against the histories it records. */

const harness = useScoutWorkflowHarness();

type History = Awaited<ReturnType<WorkflowHandle["fetchHistory"]>>;

const stage = "dev" as const;
const SOURCE_PUUID = LeaguePuuidSchema.parse("s".repeat(78));
const POLL_OWNER = IsoInstantSchema.parse("2026-09-13T07:59:00.000Z");

async function recordOneMatchDiscovery(workflowId: string): Promise<History> {
  const store = createScoutMatchStore();
  await harness.startWorkers({
    ...scoutMatchActivityStubs(store),
    discoverPostMatchIds: () => ({
      outcome: "scanned",
      riotMatchIds: [MATCH_ID],
      matches: [
        {
          riotMatchId: MATCH_ID,
          sourcePuuid: SOURCE_PUUID,
          deliveryMode: "live",
          gameEndTimestamp: 1_700_000_000_000,
        },
      ],
      complete: true,
      pollOwner: POLL_OWNER,
    }),
  });
  const handle = await harness
    .client()
    .workflow.start(scoutPostMatchDiscoveryWorkflow, {
      taskQueue: "scout-dev",
      workflowId,
      args: [
        scoutPostMatchDiscoveryInputCodec.serialize({
          stage,
          trigger: "schedule",
        }),
      ],
    });
  await handle.result();
  return await handle.fetchHistory();
}

test("a match run replays its recorded history", async () => {
  await harness.startWorkers(scoutMatchActivityStubs(createScoutMatchStore()));
  const handle = await harness
    .client()
    .workflow.start(scoutMatchProcessingWorkflow, {
      taskQueue: "scout-dev",
      workflowId: "match-core-replay",
      args: [
        scoutMatchProcessingInputCodec.serialize({
          stage,
          riotMatchId: RiotMatchIdSchema.parse(MATCH_ID),
        }),
      ],
    });
  await handle.result();
  const recorded = await handle.fetchHistory();

  expect(
    (recorded.events ?? []).filter(
      (event) =>
        event.activityTaskScheduledEventAttributes?.activityType?.name ===
        "mintPostmatchNotificationIntents",
    ),
  ).toHaveLength(1);
  await replayRecordedHistory(recorded);
}, 120_000);

test("a non-beta archive-only match still finalizes its tournament", async () => {
  const store = createScoutMatchStore({ policy: "ARCHIVE_ONLY" });
  await harness.startWorkers(scoutMatchActivityStubs(store));
  const handle = await harness
    .client()
    .workflow.start(scoutMatchProcessingWorkflow, {
      taskQueue: "scout-dev",
      workflowId: "match-core-archive-only-non-beta",
      args: [
        scoutMatchProcessingInputCodec.serialize({
          stage,
          riotMatchId: RiotMatchIdSchema.parse(MATCH_ID),
        }),
      ],
    });
  await handle.result();

  expect(store.calls).toContain("finalizeTournamentResult");
  expect(store.calls).not.toContain("settleMatchMarkets");
}, 120_000);

test("a discovery replays its recorded history", async () => {
  const recorded = await recordOneMatchDiscovery("discovery-replay");

  expect(
    (recorded.events ?? []).filter(
      (event) =>
        event.activityTaskScheduledEventAttributes?.activityType?.name ===
        "resolvePostMatchDiscoveryOwnerV2",
    ),
  ).toHaveLength(0);
  await replayRecordedHistory(recorded);
}, 120_000);

test("a prematch poll replays its recorded history", async () => {
  await harness.startWorkers(
    scoutPrematchActivityStubs(createScoutPrematchStore(), []),
  );
  const handle = await harness
    .client()
    .workflow.start(scoutPrematchDiscoveryWorkflow, {
      taskQueue: "scout-dev",
      workflowId: "prematch-discovery-replay",
      args: [scoutPrematchDiscoveryInputCodec.serialize({ stage })],
    });
  await handle.result();

  const recorded = await handle.fetchHistory();

  expect((recorded.events ?? []).length).toBeGreaterThan(0);
  await expect(replayRecordedHistory(recorded)).resolves.toBeUndefined();
}, 120_000);

test("a prematch game replays its recorded history", async () => {
  const store = createScoutPrematchStore();
  await harness.startWorkers(
    scoutPrematchActivityStubs(store),
    scoutPrematchBackgroundStubs(store),
  );
  const handle = await harness
    .client()
    .workflow.start(scoutPrematchGameWorkflow, {
      taskQueue: "scout-dev",
      workflowId: "prematch-game-replay",
      args: [
        scoutPrematchGameInputCodec.serialize({ stage, gameRef: GAME_REF }),
      ],
    });
  await handle.result();
  const recorded = await handle.fetchHistory();

  expect((recorded.events ?? []).length).toBeGreaterThan(0);
  await expect(replayRecordedHistory(recorded)).resolves.toBeUndefined();
}, 120_000);
