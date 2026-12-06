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
import { SCOUT_GENERATION_RENAME_PATCH } from "./generation-rename.ts";
import {
  SCOUT_ARCHIVE_ONLY_NO_EFFECTS_PATCH,
  SCOUT_MATCH_EVIDENCE_PREPARATION_PATCH,
} from "./evidence/match.ts";
import {
  expectRetiredGatesReplay,
  recordedPatchMarkers,
} from "./retired-patches.test-fixtures.ts";
import {
  createScoutMatchStore,
  scoutMatchActivityStubs,
  MATCH_ID,
} from "./match.test-fixtures.ts";
import { useScoutWorkflowHarness } from "./workflow-harness.test-fixtures.ts";
import {
  createScoutPrematchStore,
  GAME_REF,
  scoutPrematchActivityStubs,
  scoutPrematchBackgroundStubs,
} from "./prematch.test-fixtures.ts";

/**
 * This Workflow family, replayed against histories recorded through retired
 * patch gates.
 *
 * Each case rewrites each remaining deprecated patch marker back to the
 * non-deprecated marker the gated release recorded. Retained histories carry
 * exactly those, and core refuses a non-deprecated marker no command claims, so
 * the replay proves each `deprecatePatch` still claims its marker at the
 * command where the gate stood.
 */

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

// ─── Histories recorded through the retired gates ─────────────────────────

/** The temporal-ui-current-details patch every phase update records. */
const UI_DETAILS_PATCH = "temporal-ui-current-details-v1";

/** Beta-only retired gates: dev and prod runs never evaluate them. */
const BETA_ONLY_PATCHES = [
  SCOUT_MATCH_EVIDENCE_PREPARATION_PATCH,
  SCOUT_ARCHIVE_ONLY_NO_EFFECTS_PATCH,
] as const;

test("a match run records its retired gates and replays as the gated release", async () => {
  await harness.startWorkers(scoutMatchActivityStubs(createScoutMatchStore()));
  const handle = await harness
    .client()
    .workflow.start(scoutMatchProcessingWorkflow, {
      taskQueue: "scout-dev",
      workflowId: "match-core-retired-gates",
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
  // A non-beta run takes the same path the beta-only gates never touched.
  expect(recordedPatchMarkers(recorded, BETA_ONLY_PATCHES)).toEqual({});
  await expectRetiredGatesReplay(recorded, [
    UI_DETAILS_PATCH,
    SCOUT_GENERATION_RENAME_PATCH,
  ]);
}, 120_000);

test("a non-beta archive-only match still finalizes and records no beta-only marker", async () => {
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
  expect(
    recordedPatchMarkers(await handle.fetchHistory(), BETA_ONLY_PATCHES),
  ).toEqual({});
}, 120_000);

test("a discovery records its retired gates and replays as the gated release", async () => {
  const recorded = await recordOneMatchDiscovery("discovery-retired-gates");

  expect(
    (recorded.events ?? []).filter(
      (event) =>
        event.activityTaskScheduledEventAttributes?.activityType?.name ===
        "resolvePostMatchDiscoveryOwnerV2",
    ),
  ).toHaveLength(0);
  await expectRetiredGatesReplay(recorded, [
    UI_DETAILS_PATCH,
    SCOUT_GENERATION_RENAME_PATCH,
  ]);
}, 120_000);

test("a prematch poll records its retired gates and replays as the gated release", async () => {
  await harness.startWorkers(
    scoutPrematchActivityStubs(createScoutPrematchStore(), []),
  );
  const handle = await harness
    .client()
    .workflow.start(scoutPrematchDiscoveryWorkflow, {
      taskQueue: "scout-dev",
      workflowId: "prematch-discovery-retired-gates",
      args: [scoutPrematchDiscoveryInputCodec.serialize({ stage })],
    });
  await handle.result();

  await expectRetiredGatesReplay(await handle.fetchHistory(), [
    UI_DETAILS_PATCH,
    SCOUT_GENERATION_RENAME_PATCH,
  ]);
}, 120_000);

test("a prematch game records its retired gates and replays as the gated release", async () => {
  const store = createScoutPrematchStore();
  await harness.startWorkers(
    scoutPrematchActivityStubs(store),
    scoutPrematchBackgroundStubs(store),
  );
  const handle = await harness
    .client()
    .workflow.start(scoutPrematchGameWorkflow, {
      taskQueue: "scout-dev",
      workflowId: "prematch-game-retired-gates",
      args: [
        scoutPrematchGameInputCodec.serialize({ stage, gameRef: GAME_REF }),
      ],
    });
  await handle.result();

  await expectRetiredGatesReplay(await handle.fetchHistory(), [
    UI_DETAILS_PATCH,
    SCOUT_GENERATION_RENAME_PATCH,
  ]);
}, 120_000);
