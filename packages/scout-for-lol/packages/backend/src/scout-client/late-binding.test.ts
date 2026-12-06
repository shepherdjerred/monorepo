import { RawMatchSchema } from "@scout-for-lol/data";
import {
  SCOUT_CLIENT_MATCH_TERMINAL_RECEIPT_KIND,
  SCOUT_MATCH_RECEIPT_KINDS,
} from "@scout-for-lol/temporal/match-receipts";
import { beforeEach, expect, test, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  prisma: {},
  readState: vi.fn(),
  resolveContext: vi.fn(),
  finalizeCustom: vi.fn(),
  duelNeedsTimeline: vi.fn(),
  fetchTimeline: vi.fn(),
  processDuel: vi.fn(),
  readLegacyCompletion: vi.fn(),
  effectsAllowed: vi.fn(),
}));

vi.mock("#src/configuration.ts", () => ({
  default: { environment: "beta" },
}));
vi.mock("#src/database/index.ts", () => ({ prisma: mocks.prisma }));
vi.mock("#src/evidence/admission.ts", () => ({
  matchEffectsAllowed: mocks.effectsAllowed,
}));
vi.mock("#src/customs/riot-results.ts", () => ({
  finalizeManagedCustomResult: mocks.finalizeCustom,
}));
vi.mock("#src/league/tasks/postmatch/match-report-standard.ts", () => ({
  fetchPostmatchTimeline: mocks.fetchTimeline,
}));
vi.mock("#src/temporal/match/legacy-completion.ts", () => ({
  readLegacyMatchCompletion: mocks.readLegacyCompletion,
}));
vi.mock("#src/progression/duels/results.ts", () => ({
  duelMatchNeedsTimeline: mocks.duelNeedsTimeline,
  processDuelResult: mocks.processDuel,
}));
vi.mock("#src/temporal/match/match-context.ts", () => ({
  resolveScoutMatchContext: mocks.resolveContext,
}));
vi.mock("#src/temporal/match/match-reads.ts", () => ({
  readMatchPipelineState: mocks.readState,
}));

const { ClientBindingReconciliationPending, reconcileProcessedClientBinding } =
  await import("./late-binding.ts");
const { classicEndOfGameMatch } =
  await import("#src/testing/scout-client/end-of-game-fixtures.ts");
const matchData = RawMatchSchema.parse(
  await Bun.file("../../testdata/rift.json").json(),
);
const riotMatchId = matchData.metadata.matchId;

function pipelineState(
  receiptKinds: readonly string[],
  options: {
    readonly owner?: "legacy-v1" | "temporal-v2";
    readonly deliveryMode?: "live" | "silent-backfill";
    readonly policy?: "ARCHIVE_ONLY" | "FULL";
  } = {},
) {
  return {
    kind: "present",
    state: {
      riotMatchId,
      owner: { kind: options.owner ?? "temporal-v2" },
      policy: options.policy ?? "FULL",
      deliveryMode: options.deliveryMode ?? "live",
      promoted: true,
      receiptKinds,
      intents: [],
      trackedAccounts: {
        total: 1,
        cursorAdvanced: 0,
      },
    },
  } as const;
}

function expectBindingProjectors(): void {
  expect(mocks.finalizeCustom).toHaveBeenCalledWith(
    mocks.prisma,
    matchData,
    "SCOUT_CLIENT",
  );
  expect(mocks.fetchTimeline).toHaveBeenCalledWith(
    matchData,
    riotMatchId,
    [],
    "required_if_available",
  );
  expect(mocks.processDuel).toHaveBeenCalledWith(
    matchData,
    { info: { frames: [] } },
    "beta",
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.effectsAllowed.mockResolvedValue(true);
  mocks.readState.mockResolvedValue({ kind: "absent" });
  mocks.resolveContext.mockResolvedValue({
    riotMatchId,
    matchData,
    matchDataSource: "SCOUT_CLIENT",
    trackedPlayers: [],
  });
  mocks.duelNeedsTimeline.mockResolvedValue(true);
  mocks.fetchTimeline.mockResolvedValue({ info: { frames: [] } });
  mocks.readLegacyCompletion.mockResolvedValue({ completed: false });
});

test("leaves a new match for its ordinary workflow", async () => {
  await expect(reconcileProcessedClientBinding(riotMatchId)).resolves.toBe(
    false,
  );

  expect(mocks.resolveContext).not.toHaveBeenCalled();
  expect(mocks.finalizeCustom).not.toHaveBeenCalled();
});

test("asks the caller to retry while the match pipeline is still applying binding stages", async () => {
  mocks.readState.mockResolvedValue(
    pipelineState([SCOUT_MATCH_RECEIPT_KINDS.observation]),
  );

  const pending = reconcileProcessedClientBinding(riotMatchId);
  await expect(pending).rejects.toBeInstanceOf(
    ClientBindingReconciliationPending,
  );
  await expect(pending).rejects.toMatchObject({ riotMatchId });

  expect(mocks.resolveContext).not.toHaveBeenCalled();
  expect(mocks.finalizeCustom).not.toHaveBeenCalled();
});

test("acknowledges a durable terminal reconciliation without replaying it", async () => {
  mocks.readState.mockResolvedValue(
    pipelineState([SCOUT_CLIENT_MATCH_TERMINAL_RECEIPT_KIND]),
  );

  await expect(reconcileProcessedClientBinding(riotMatchId)).resolves.toBe(
    false,
  );

  expect(mocks.resolveContext).not.toHaveBeenCalled();
  expect(mocks.finalizeCustom).not.toHaveBeenCalled();
});

test("replays binding-dependent projectors after their stage receipts stand", async () => {
  mocks.readState.mockResolvedValue(
    pipelineState([
      SCOUT_MATCH_RECEIPT_KINDS.settlement,
      SCOUT_MATCH_RECEIPT_KINDS.progression,
      SCOUT_MATCH_RECEIPT_KINDS.tournament,
    ]),
  );

  await expect(reconcileProcessedClientBinding(riotMatchId)).resolves.toBe(
    true,
  );

  expectBindingProjectors();
});

test("historical late binding cannot replay product effects", async () => {
  mocks.effectsAllowed.mockResolvedValue(false);
  mocks.readState.mockResolvedValue(
    pipelineState(
      [
        SCOUT_MATCH_RECEIPT_KINDS.settlement,
        SCOUT_MATCH_RECEIPT_KINDS.progression,
        SCOUT_MATCH_RECEIPT_KINDS.tournament,
      ],
      { deliveryMode: "silent-backfill" },
    ),
  );

  await expect(reconcileProcessedClientBinding(riotMatchId)).resolves.toBe(
    true,
  );
  expect(mocks.finalizeCustom).not.toHaveBeenCalled();
});

test("keeps ARCHIVE_ONLY late binding free of product and progression effects", async () => {
  mocks.effectsAllowed.mockResolvedValue(false);
  mocks.readState.mockResolvedValue(
    pipelineState([SCOUT_MATCH_RECEIPT_KINDS.tournament], {
      policy: "ARCHIVE_ONLY",
    }),
  );

  await expect(reconcileProcessedClientBinding(riotMatchId)).resolves.toBe(
    true,
  );

  expect(mocks.finalizeCustom).not.toHaveBeenCalled();
  expect(mocks.duelNeedsTimeline).not.toHaveBeenCalled();
  expect(mocks.fetchTimeline).not.toHaveBeenCalled();
  expect(mocks.processDuel).not.toHaveBeenCalled();
});

test("replays binding projectors for a match the retired v1 pipeline owned", async () => {
  mocks.readState.mockResolvedValue(pipelineState([], { owner: "legacy-v1" }));
  mocks.readLegacyCompletion.mockResolvedValue({ completed: true });

  await expect(reconcileProcessedClientBinding(riotMatchId)).resolves.toBe(
    true,
  );

  expectBindingProjectors();
  expect(mocks.readLegacyCompletion).toHaveBeenCalledWith({
    stage: "beta",
    riotMatchId,
  });
});

test("an end-of-game record replays only the duel stage, which reviews it without a timeline", async () => {
  const record = await classicEndOfGameMatch();
  mocks.resolveContext.mockResolvedValue({
    riotMatchId,
    matchData: record,
    matchDataSource: "SCOUT_CLIENT",
    trackedPlayers: [],
  });
  mocks.readState.mockResolvedValue(
    pipelineState([
      SCOUT_MATCH_RECEIPT_KINDS.settlement,
      SCOUT_MATCH_RECEIPT_KINDS.progression,
      SCOUT_MATCH_RECEIPT_KINDS.tournament,
    ]),
  );

  await expect(reconcileProcessedClientBinding(riotMatchId)).resolves.toBe(
    true,
  );

  // A managed custom result needs the complete match, and so does a timeline.
  expect(mocks.finalizeCustom).not.toHaveBeenCalled();
  expect(mocks.fetchTimeline).not.toHaveBeenCalled();
  expect(mocks.processDuel).toHaveBeenCalledWith(record, undefined, "beta");
});
