import { describe, expect, test, vi } from "vitest";
import {
  DEFAULT_HALL_RECORDS,
  QueueTypeSchema,
  RawMatchSchema,
  classifyHallQueueFamily,
  isHallEligibleMatch,
  type HallQueueFamilyId,
  type HallRecordId,
  type RawMatch,
} from "@scout-for-lol/data";
import {
  RiotMatchIdSchema,
  type RiotMatchId,
} from "@scout-for-lol/domain/identity/brands.ts";
import type { LeaguePuuid } from "@scout-for-lol/domain/identity/league-account.ts";
import { z } from "zod";
import type {
  HallStandings,
  HallTrackedAccount,
} from "#src/progression/hall/rankings.ts";
import { flattenMatch } from "#src/report-lake/flatten.ts";
import { createHallIntegrationHarness } from "#src/testing/progression/hall-fixtures.ts";
import { loadRawMatchFixture } from "#src/testing/report-lake/raw-capture-fixtures.ts";
import {
  testAccountId,
  testGuildId,
  testPuuid,
} from "#src/testing/test-ids.ts";

const GUILD = testGuildId("5100");
const ACTOR = testAccountId("5100");
// Intentionally choose PUUIDs whose lexicographic order disagrees with
// account.id order (Alice id=1 has "z-alice", Bob id=2 has "a-bob") to verify
// same-match tie ordering matches live evaluation deterministically.
const ALICE = testPuuid("z-parity-alice");
const BOB = testPuuid("a-parity-bob");
const CAROL = testPuuid("m-parity-carol");

const TRACKING_EARLY = new Date("2026-09-01T00:00:00.000Z");
const TRACKING_CAROL = new Date("2026-09-10T00:00:00.000Z");
const BASE_END = Date.parse("2026-09-12T12:00:00.000Z");
const FIXTURE = await loadRawMatchFixture();

const ENABLED_FAMILIES: readonly HallQueueFamilyId[] = [
  "ranked_sr",
  "unranked_sr",
  "aram",
  "arena",
];

let seq = 0;

const {
  prisma,
  io,
  evaluateHallMatch,
  lockHallRecords,
  runHallBaseline,
  requestFullHallBaseline,
  writeMatchStagingFile,
  recordObservation,
  rebuildHall,
} = await createHallIntegrationHarness({
  dbName: "scout-hall-baseline-parity",
  lakeDirPrefix: "scout-hall-parity-lake-",
  guildId: GUILD,
  actorDiscordId: ACTOR,
  channelId: null,
  enabledQueueFamilies: ENABLED_FAMILIES,
  enabledRecords: DEFAULT_HALL_RECORDS,
  players: [
    { alias: "Alice", puuid: ALICE, createdTime: TRACKING_EARLY },
    { alias: "Bob", puuid: BOB, createdTime: TRACKING_EARLY },
    { alias: "Carol", puuid: CAROL, createdTime: TRACKING_CAROL },
  ],
  reuseActiveBaseline: false,
  onBeforeEach: () => {
    seq = 0;
  },
});

const { calculateHallStandings } =
  await import("#src/progression/hall/history.ts");
const {
  addHallCandidate,
  hallCandidateFor,
  hallCellKey,
  hallHolderFor,
  hallRankingsColumns,
} = await import("#src/progression/hall/rankings.ts");

const ZERO_PARTICIPANT_STATS = {
  kills: 0,
  assists: 0,
  pentaKills: 0,
  totalDamageDealtToChampions: 0,
  totalDamageTaken: 0,
  damageSelfMitigated: 0,
  totalMinionsKilled: 0,
  neutralMinionsKilled: 0,
  goldEarned: 0,
  totalHealsOnTeammates: 0,
  visionScore: 0,
  wardsKilled: 0,
  damageDealtToObjectives: 0,
  damageDealtToTurrets: 0,
  timeCCingOthers: 0,
  longestTimeSpentLiving: 0,
  totalTimeSpentDead: 0,
  gameEndedInEarlySurrender: false,
  teamEarlySurrendered: false,
};

type ParticipantStats = Partial<typeof ZERO_PARTICIPANT_STATS> & {
  readonly puuid: LeaguePuuid;
};

type MatchSpec = {
  readonly matchId?: RiotMatchId;
  readonly queueId: number;
  readonly gameMode?: string;
  readonly gameType?: string;
  readonly tournamentCode?: string;
  readonly endOfGameResult?: string;
  readonly gameDuration: number;
  readonly gameEndTimestamp: number;
  readonly participants: readonly ParticipantStats[];
};

function buildMatch(spec: MatchSpec): RawMatch {
  seq += 1;
  const gameId = 5_100_000_000 + seq;
  const matchId =
    spec.matchId ?? RiotMatchIdSchema.parse(`NA1_${String(gameId)}`);
  const gameStartTimestamp = spec.gameEndTimestamp - spec.gameDuration * 1000;
  const participants = FIXTURE.info.participants.map((participant, index) => {
    const stats = spec.participants[index];
    if (stats === undefined) return participant;
    return {
      ...participant,
      ...ZERO_PARTICIPANT_STATS,
      ...stats,
    };
  });
  return RawMatchSchema.parse({
    metadata: {
      ...FIXTURE.metadata,
      matchId,
      participants: participants.map((participant) => participant.puuid),
    },
    info: {
      ...FIXTURE.info,
      gameId,
      gameCreation: gameStartTimestamp,
      gameStartTimestamp,
      gameEndTimestamp: spec.gameEndTimestamp,
      gameDuration: spec.gameDuration,
      queueId: spec.queueId,
      gameMode: spec.gameMode ?? "CLASSIC",
      gameType: spec.gameType ?? "MATCHED_GAME",
      ...(spec.tournamentCode === undefined
        ? {}
        : { tournamentCode: spec.tournamentCode }),
      endOfGameResult: spec.endOfGameResult ?? "GameComplete",
      participants,
    },
  });
}

function buildRankedAndUnrankedMatches(): RawMatch[] {
  return [
    // 1. Before Carol's trackingStartedAt by 1ms: huge Carol stats MUST be
    //    excluded for Carol while Alice's stats in the same game ARE counted.
    buildMatch({
      queueId: 420,
      gameDuration: 1800,
      gameEndTimestamp: TRACKING_CAROL.getTime() - 1,
      participants: [
        {
          puuid: CAROL,
          kills: 888,
          assists: 888,
          pentaKills: 9,
          totalDamageDealtToChampions: 999_999,
          goldEarned: 999_999,
        },
        {
          puuid: ALICE,
          kills: 12,
          assists: 14,
          pentaKills: 0,
          totalDamageDealtToChampions: 24_000,
          totalDamageTaken: 18_500,
          damageSelfMitigated: 15_000,
          totalMinionsKilled: 180,
          neutralMinionsKilled: 20,
          goldEarned: 13_200,
          totalHealsOnTeammates: 1200,
          visionScore: 42,
          wardsKilled: 9,
          damageDealtToObjectives: 14_000,
          damageDealtToTurrets: 4500,
          timeCCingOthers: 31,
          longestTimeSpentLiving: 620,
          totalTimeSpentDead: 140,
        },
      ],
    }),
    // 2. Exact boundary: Carol's gameEndTimestamp === trackingStartedAt AND
    //    gameDuration === 300 (minimum valid duration) in Flex (ranked_sr).
    buildMatch({
      queueId: 440,
      gameDuration: 300,
      gameEndTimestamp: TRACKING_CAROL.getTime(),
      participants: [
        {
          puuid: CAROL,
          kills: 15,
          assists: 20,
          pentaKills: 1,
          totalDamageDealtToChampions: 11_000,
          totalDamageTaken: 9000,
          damageSelfMitigated: 8500,
          totalMinionsKilled: 40,
          neutralMinionsKilled: 5,
          goldEarned: 6400,
          totalHealsOnTeammates: 2600,
          visionScore: 18,
          wardsKilled: 4,
          damageDealtToObjectives: 7500,
          damageDealtToTurrets: 3100,
          timeCCingOthers: 19,
          longestTimeSpentLiving: 300,
          totalTimeSpentDead: 25,
        },
      ],
    }),
    // 3. Same-match tie between Alice (id=1, "z-...") and Bob (id=2, "a-...")
    //    at #1 kills (25), #1 pentakills (2), and varied stats across all 18 metrics.
    buildMatch({
      queueId: 420,
      gameDuration: 1800,
      gameEndTimestamp: BASE_END + 60_000,
      participants: [
        {
          puuid: ALICE,
          kills: 25,
          assists: 18,
          pentaKills: 2,
          totalDamageDealtToChampions: 62_000,
          totalDamageTaken: 41_000,
          damageSelfMitigated: 55_000,
          totalMinionsKilled: 260,
          neutralMinionsKilled: 40,
          goldEarned: 21_500,
          totalHealsOnTeammates: 8400,
          visionScore: 88,
          wardsKilled: 19,
          damageDealtToObjectives: 42_000,
          damageDealtToTurrets: 13_500,
          timeCCingOthers: 67,
          longestTimeSpentLiving: 1240,
          totalTimeSpentDead: 310,
        },
        {
          puuid: BOB,
          kills: 25,
          assists: 32,
          pentaKills: 2,
          totalDamageDealtToChampions: 54_000,
          totalDamageTaken: 48_000,
          damageSelfMitigated: 55_000,
          totalMinionsKilled: 210,
          neutralMinionsKilled: 15,
          goldEarned: 19_800,
          totalHealsOnTeammates: 14_200,
          visionScore: 112,
          wardsKilled: 24,
          damageDealtToObjectives: 38_000,
          damageDealtToTurrets: 9800,
          timeCCingOthers: 95,
          longestTimeSpentLiving: 1100,
          totalTimeSpentDead: 420,
        },
      ],
    }),
    // 4. Repeat score by Alice (kills=25 again -> earliest match #3 wins) +
    //    Carol ties #1 kills=25 later (3-way tie: Alice, Bob, Carol).
    buildMatch({
      queueId: 440,
      gameDuration: 1800,
      gameEndTimestamp: BASE_END + 120_000,
      participants: [
        {
          puuid: ALICE,
          kills: 25,
          assists: 20,
          pentaKills: 0,
          totalDamageDealtToChampions: 48_000,
          totalDamageTaken: 35_000,
          damageSelfMitigated: 40_000,
          totalMinionsKilled: 240,
          neutralMinionsKilled: 30,
          goldEarned: 18_000,
          totalHealsOnTeammates: 4000,
          visionScore: 70,
          wardsKilled: 15,
          damageDealtToObjectives: 28_000,
          damageDealtToTurrets: 11_000,
          timeCCingOthers: 52,
          longestTimeSpentLiving: 980,
          totalTimeSpentDead: 250,
        },
        {
          puuid: CAROL,
          kills: 25,
          assists: 10,
          pentaKills: 1,
          totalDamageDealtToChampions: 59_500,
          totalDamageTaken: 44_000,
          damageSelfMitigated: 49_000,
          totalMinionsKilled: 275,
          neutralMinionsKilled: 35,
          goldEarned: 22_100,
          totalHealsOnTeammates: 9500,
          visionScore: 95,
          wardsKilled: 21,
          damageDealtToObjectives: 45_000,
          damageDealtToTurrets: 14_200,
          timeCCingOthers: 84,
          longestTimeSpentLiving: 1450,
          totalTimeSpentDead: 380,
        },
      ],
    }),
    // 5. Alice at #1 (25) AND #2 (18); Bob ties #3 (15); #4 (12) drops out.
    buildMatch({
      queueId: 420,
      gameDuration: 1500,
      gameEndTimestamp: BASE_END + 180_000,
      participants: [
        { puuid: ALICE, kills: 18, assists: 14, goldEarned: 15_000 },
        { puuid: BOB, kills: 15, assists: 8, goldEarned: 12_000 },
      ],
    }),
    // 6. Unranked SR: pentakills=0 stays null/empty, wards_cleared=0 stores 0.
    buildMatch({
      queueId: 400,
      gameDuration: 1200,
      gameEndTimestamp: BASE_END + 240_000,
      participants: [
        {
          puuid: ALICE,
          kills: 7,
          assists: 9,
          pentaKills: 0,
          totalDamageDealtToChampions: 16_000,
          wardsKilled: 0,
          totalHealsOnTeammates: 0,
        },
      ],
    }),
  ];
}

function buildRoundingAndIneligibleMatches(): RawMatch[] {
  return [
    // 7. ARAM: IEEE-754 toFixed(2) boundary cases:
    //    18 / (1600 / 60) -> 0.67 (naive ROUND = 0.68)
    //    20002 / (1600 / 60) -> 750.07 (naive ROUND = 750.08)
    buildMatch({
      queueId: 450,
      gameMode: "ARAM",
      gameDuration: 1600,
      gameEndTimestamp: BASE_END + 300_000,
      participants: [
        {
          puuid: ALICE,
          kills: 14,
          totalMinionsKilled: 18,
          totalDamageDealtToChampions: 20_002,
        },
        {
          puuid: BOB,
          kills: 11,
          totalMinionsKilled: 2,
          totalDamageDealtToChampions: 18_002,
        },
      ],
    }),
    // 8. ARAM: exact binary half-way (5 / 8 = 0.625 -> 0.63; 5001 / 8 -> 625.13).
    buildMatch({
      queueId: 450,
      gameMode: "ARAM",
      gameDuration: 480,
      gameEndTimestamp: BASE_END + 360_000,
      participants: [
        {
          puuid: CAROL,
          kills: 9,
          totalMinionsKilled: 5,
          totalDamageDealtToChampions: 5001,
        },
      ],
    }),
    // 9. ARAM: post-rounding tie with Alice's 0.67 from different raw numbers.
    buildMatch({
      queueId: 450,
      gameMode: "ARAM",
      gameDuration: 1791,
      gameEndTimestamp: BASE_END + 420_000,
      participants: [
        {
          puuid: BOB,
          kills: 10,
          totalMinionsKilled: 20,
          totalDamageDealtToChampions: 22_390,
        },
      ],
    }),
    // 10. Arena: 17 / (2400 / 60) -> 0.42; 7 / (2400 / 60) -> 0.17 (naive ROUND = 0.43, 0.18).
    buildMatch({
      queueId: 1700,
      gameMode: "CHERRY",
      gameDuration: 2400,
      gameEndTimestamp: BASE_END + 480_000,
      participants: [
        {
          puuid: ALICE,
          kills: 16,
          totalMinionsKilled: 17,
          totalDamageDealtToChampions: 34_003,
        },
        {
          puuid: CAROL,
          kills: 16,
          totalMinionsKilled: 7,
          totalDamageDealtToChampions: 34_007,
        },
      ],
    }),
    // 11-16. Ineligible matches with huge stats so any leak fails immediately:
    buildMatch({
      queueId: 420,
      gameDuration: 600,
      gameEndTimestamp: BASE_END + 540_000,
      participants: [
        { puuid: ALICE, kills: 999, gameEndedInEarlySurrender: true },
      ],
    }),
    buildMatch({
      queueId: 420,
      gameDuration: 600,
      gameEndTimestamp: BASE_END + 600_000,
      participants: [{ puuid: BOB, kills: 998, teamEarlySurrendered: true }],
    }),
    buildMatch({
      queueId: 420,
      gameDuration: 299,
      gameEndTimestamp: BASE_END + 660_000,
      participants: [{ puuid: CAROL, kills: 997 }],
    }),
    buildMatch({
      queueId: 420,
      gameDuration: 1800,
      gameEndTimestamp: BASE_END + 720_000,
      endOfGameResult: "Abort_Unexpected",
      participants: [{ puuid: ALICE, kills: 996 }],
    }),
    buildMatch({
      queueId: 0,
      gameType: "CUSTOM_GAME",
      gameDuration: 1800,
      gameEndTimestamp: BASE_END + 780_000,
      participants: [{ puuid: ALICE, kills: 995 }],
    }),
    buildMatch({
      queueId: 0,
      tournamentCode: "NA1-tourney-code",
      gameDuration: 1800,
      gameEndTimestamp: BASE_END + 840_000,
      participants: [{ puuid: BOB, kills: 994 }],
    }),
  ];
}

/** Reference in-memory JS fold over `flattenMatch` rows (matches live order). */
function referenceFoldStandings(options: {
  readonly matches: readonly RawMatch[];
  readonly accounts: readonly HallTrackedAccount[];
  readonly families: readonly HallQueueFamilyId[];
  readonly records: readonly HallRecordId[];
}): Map<string, HallStandings> {
  const orderedAccounts = [...options.accounts].toSorted((a, b) => a.id - b.id);
  const enabledFamilies = new Set(options.families);
  const orderedMatches = [...options.matches].toSorted((a, b) => {
    const diff = a.info.gameEndTimestamp - b.info.gameEndTimestamp;
    return diff === 0
      ? a.metadata.matchId.localeCompare(b.metadata.matchId)
      : diff;
  });
  const values = new Map<string, HallStandings>();

  for (const match of orderedMatches) {
    const flattened = flattenMatch(match);
    const queueValue = flattened[0]?.queue;
    if (queueValue === null || queueValue === undefined) continue;
    const queue = QueueTypeSchema.parse(queueValue);
    const family = classifyHallQueueFamily(queue);
    if (family === null || !enabledFamilies.has(family)) continue;

    const byPuuid = new Map(
      flattened
        .filter((row) => row.puuid !== null)
        .map((row) => [
          row.puuid,
          {
            ...row,
            match_id: match.metadata.matchId,
            game_end_at: new Date(match.info.gameEndTimestamp).toISOString(),
            queue,
          },
        ]),
    );
    for (const account of orderedAccounts) {
      const row = byPuuid.get(account.puuid);
      if (row === undefined || !isHallEligibleMatch(row, account.createdTime)) {
        continue;
      }
      const holder = hallHolderFor(account);
      for (const recordId of options.records) {
        const key = hallCellKey(family, recordId);
        values.set(
          key,
          addHallCandidate(
            values.get(key) ?? [],
            hallCandidateFor(row, holder, family, recordId),
          ),
        );
      }
    }
  }
  return values;
}

type NormalizedCell = {
  readonly queueFamilyId: string;
  readonly recordId: string;
  readonly baselineStatus: string;
  readonly currentValue: number | null;
  readonly holders: unknown;
  readonly evidence: unknown;
  readonly standings: unknown;
};

function referenceNormalizedCells(
  matches: readonly RawMatch[],
  accounts: readonly HallTrackedAccount[],
): NormalizedCell[] {
  const referenceStandings = referenceFoldStandings({
    matches,
    accounts,
    families: ENABLED_FAMILIES,
    records: DEFAULT_HALL_RECORDS,
  });
  return ENABLED_FAMILIES.flatMap((queueFamilyId) =>
    DEFAULT_HALL_RECORDS.map((recordId) => {
      const standings =
        referenceStandings.get(hallCellKey(queueFamilyId, recordId)) ?? [];
      const columns = hallRankingsColumns(standings, 0);
      return {
        queueFamilyId,
        recordId,
        baselineStatus: "ready",
        currentValue: columns.currentValue,
        holders: JSON.parse(columns.holdersJson),
        evidence: JSON.parse(columns.evidenceJson),
        standings,
      };
    }),
  ).toSorted((a, b) =>
    a.queueFamilyId === b.queueFamilyId
      ? a.recordId.localeCompare(b.recordId)
      : a.queueFamilyId.localeCompare(b.queueFamilyId),
  );
}

async function snapshotCells(): Promise<NormalizedCell[]> {
  const cells = await prisma.hallRecordCell.findMany({
    where: { guildId: GUILD },
    orderBy: [{ queueFamilyId: "asc" }, { recordId: "asc" }],
  });
  return cells.map((cell) => {
    const rankings = z
      .strictObject({
        baselineRevision: z.number(),
        standings: z.array(z.unknown()),
      })
      .parse(JSON.parse(cell.rankingsJson ?? "null"));
    return {
      queueFamilyId: cell.queueFamilyId,
      recordId: cell.recordId,
      baselineStatus: cell.baselineStatus,
      currentValue: cell.currentValue,
      holders: JSON.parse(cell.holdersJson),
      evidence: JSON.parse(cell.evidenceJson),
      standings: rankings.standings,
    };
  });
}

function assertSpotChecks(cells: readonly NormalizedCell[]): void {
  const cellOf = (family: HallQueueFamilyId, record: HallRecordId) => {
    const found = cells.find(
      (cell) => cell.queueFamilyId === family && cell.recordId === record,
    );
    if (found === undefined) {
      throw new Error(`Missing cell ${family}:${record}`);
    }
    return found;
  };

  // 1. All ineligible matches (992-999, 888) excluded; 3-way tie at 25 kills
  //    with deterministic [Alice, Bob, Carol] order (same-match tie honors account.id).
  const rankedKills = cellOf("ranked_sr", "kills");
  expect(rankedKills.currentValue).toBe(25);
  expect(rankedKills.holders).toEqual([
    expect.objectContaining({ playerAlias: "Alice" }),
    expect.objectContaining({ playerAlias: "Bob" }),
    expect.objectContaining({ playerAlias: "Carol" }),
  ]);
  expect(rankedKills.standings).toEqual([
    expect.objectContaining({ value: 25 }),
    expect.objectContaining({ value: 18 }),
    expect.objectContaining({ value: 15 }),
  ]);

  // 2. Pentakills=0 produces null/empty in unranked_sr, while wards_cleared=0 stores 0.
  expect(cellOf("unranked_sr", "pentakills").currentValue).toBeNull();
  expect(cellOf("unranked_sr", "pentakills").standings).toEqual([]);
  expect(cellOf("unranked_sr", "wards_cleared").currentValue).toBe(0);

  // 3. Per-minute JS toFixed(2) boundary parity:
  const aramCspm = cellOf("aram", "cs_per_minute");
  expect(aramCspm.currentValue).toBe(0.67);
  expect(aramCspm.holders).toEqual([
    expect.objectContaining({ playerAlias: "Alice" }),
    expect.objectContaining({ playerAlias: "Bob" }),
  ]);
  expect(aramCspm.standings).toEqual([
    expect.objectContaining({ value: 0.67 }),
    expect.objectContaining({ value: 0.63 }),
    expect.objectContaining({ value: 0.07 }),
  ]);
  expect(cellOf("aram", "champion_damage_per_minute").standings).toEqual([
    expect.objectContaining({ value: 750.08 }),
    expect.objectContaining({ value: 750.07 }),
    expect.objectContaining({ value: 675.07 }),
  ]);
  expect(cellOf("arena", "cs_per_minute").standings).toEqual([
    expect.objectContaining({ value: 0.42 }),
    expect.objectContaining({ value: 0.17 }),
  ]);
}

function createSignal() {
  const { promise, resolve } = Promise.withResolvers<undefined>();
  return { promise, resolve: () => resolve(undefined) };
}

describe("Hall DuckDB baseline parity", () => {
  test("matches live flattenMatch and reference JS fold across all 18 metrics, queues, ties, rounding, remakes, exclusions, and tracking cutoffs", async () => {
    const observedMatches = [
      ...buildRankedAndUnrankedMatches(),
      ...buildRoundingAndIneligibleMatches(),
    ];
    const unobservedMatch = buildMatch({
      queueId: 420,
      gameDuration: 1800,
      gameEndTimestamp: BASE_END + 900_000,
      participants: [{ puuid: ALICE, kills: 993 }],
    });
    const silentBackfillMatch = buildMatch({
      queueId: 420,
      gameDuration: 1800,
      gameEndTimestamp: BASE_END + 960_000,
      participants: [{ puuid: BOB, kills: 992 }],
    });
    await recordObservation(silentBackfillMatch, "silent-backfill");

    for (const match of observedMatches) {
      await recordObservation(match);
      await evaluateHallMatch(match);
    }
    const liveCells = await snapshotCells();

    const accounts = await prisma.account.findMany({
      where: { serverId: GUILD },
      include: { player: true },
      orderBy: { id: "asc" },
    });
    const referenceCells = referenceNormalizedCells(observedMatches, accounts);

    for (const match of [
      ...observedMatches,
      unobservedMatch,
      silentBackfillMatch,
    ]) {
      expect(await writeMatchStagingFile(io.lakeDir, match)).toBe(true);
    }
    const progressReports: number[] = [];
    await rebuildHall((rows) => {
      progressReports.push(rows);
    });
    const duckdbCells = await snapshotCells();

    expect(duckdbCells).toHaveLength(
      ENABLED_FAMILIES.length * DEFAULT_HALL_RECORDS.length,
    );
    expect(duckdbCells).toEqual(liveCells);
    expect(duckdbCells).toEqual(referenceCells);
    expect(progressReports).toHaveLength(1);
    expect(progressReports[0]).toBeGreaterThan(0);
    assertSpotChecks(duckdbCells);
  });
});

describe("Hall DuckDB baseline lifecycle and cutoffs", () => {
  test("executes DuckDB outside Postgres transaction and advisory lock, preserves idempotency, and recovers after failure", async () => {
    const match = buildMatch({
      queueId: 420,
      gameDuration: 1800,
      gameEndTimestamp: BASE_END + 60_000,
      participants: [{ puuid: ALICE, kills: 21 }],
    });
    await recordObservation(match);
    expect(await writeMatchStagingFile(io.lakeDir, match)).toBe(true);

    const request = await requestFullHallBaseline(prisma, {
      guildId: GUILD,
      actorDiscordId: ACTOR,
      stage: "beta",
      reuseActive: false,
    });
    if (request === null) throw new Error("Expected baseline request");

    const lockAcquired = createSignal();
    const releaseLock = createSignal();
    const progressFired = createSignal();

    const holderTx = prisma.$transaction(
      async (tx) => {
        await lockHallRecords(tx, GUILD);
        lockAcquired.resolve();
        await releaseLock.promise;
      },
      { timeout: 10_000 },
    );
    await lockAcquired.promise;

    const baselinePromise = runHallBaseline(
      { stage: "beta", guildId: GUILD, revision: request.revision },
      () => {
        progressFired.resolve();
      },
    );

    // Completing DuckDB while `holderTx` holds `lockHallRecords` proves DuckDB
    // runs outside the advisory lock; staying "building" proves persist acquires it.
    await progressFired.promise;
    const whileLocked = await prisma.hallBaselineRun.findUniqueOrThrow({
      where: {
        guildId_revision: { guildId: GUILD, revision: request.revision },
      },
    });
    expect(whileLocked.baselineState).toBe("building");

    releaseLock.resolve();
    await holderTx;
    await baselinePromise;

    const readyRun = await prisma.hallBaselineRun.findUniqueOrThrow({
      where: {
        guildId_revision: { guildId: GUILD, revision: request.revision },
      },
    });
    expect(readyRun.baselineState).toBe("ready");
    expect(readyRun.startedAt).not.toBeNull();
    expect(readyRun.completedAt).not.toBeNull();

    const onProgress = vi.fn();
    await runHallBaseline(
      { stage: "beta", guildId: GUILD, revision: request.revision },
      onProgress,
    );
    expect(onProgress).not.toHaveBeenCalled();

    const retryRequest = await requestFullHallBaseline(prisma, {
      guildId: GUILD,
      actorDiscordId: ACTOR,
      stage: "beta",
      reuseActive: false,
    });
    if (retryRequest === null) throw new Error("Expected retry request");

    await expect(
      runHallBaseline(
        { stage: "beta", guildId: GUILD, revision: retryRequest.revision },
        () => {
          throw new Error("Simulated progress failure");
        },
      ),
    ).rejects.toThrow("Simulated progress failure");

    const failedRun = await prisma.hallBaselineRun.findUniqueOrThrow({
      where: {
        guildId_revision: { guildId: GUILD, revision: retryRequest.revision },
      },
    });
    expect(failedRun.baselineState).toBe("failed");
    expect(failedRun.errorMessage).toBe("Simulated progress failure");

    await runHallBaseline({
      stage: "beta",
      guildId: GUILD,
      revision: retryRequest.revision,
    });
    const recoveredCell = await prisma.hallRecordCell.findUniqueOrThrow({
      where: {
        guildId_queueFamilyId_recordId: {
          guildId: GUILD,
          queueFamilyId: "ranked_sr",
          recordId: "kills",
        },
      },
    });
    expect(recoveredCell.baselineStatus).toBe("ready");
    expect(recoveredCell.currentValue).toBe(21);
    expect(recoveredCell.baselineValue).toBe(21);
  });

  test("honors exact `before` (gameEndMs, matchId) cutoff and merges `initial` legacy standings", async () => {
    const sameTs = BASE_END + 60_000;
    const matchA = buildMatch({
      matchId: RiotMatchIdSchema.parse("NA1_5100000010"),
      queueId: 420,
      gameDuration: 1800,
      gameEndTimestamp: sameTs,
      participants: [{ puuid: ALICE, kills: 19 }],
    });
    const matchB = buildMatch({
      matchId: RiotMatchIdSchema.parse("NA1_5100000020"),
      queueId: 420,
      gameDuration: 1800,
      gameEndTimestamp: sameTs,
      participants: [{ puuid: BOB, kills: 29 }],
    });
    const matchC = buildMatch({
      matchId: RiotMatchIdSchema.parse("NA1_5100000030"),
      queueId: 420,
      gameDuration: 1800,
      gameEndTimestamp: sameTs,
      participants: [{ puuid: CAROL, kills: 39 }],
    });

    for (const match of [matchA, matchB, matchC]) {
      await recordObservation(match);
      expect(await writeMatchStagingFile(io.lakeDir, match)).toBe(true);
    }

    const accounts = await prisma.account.findMany({
      where: { serverId: GUILD },
      include: { player: true },
      orderBy: { id: "asc" },
    });
    const aliceAccount = accounts.find((account) => account.puuid === ALICE);
    if (aliceAccount === undefined) throw new Error("Missing Alice");

    const legacyInitial = new Map<string, HallStandings>([
      [
        hallCellKey("ranked_sr", "kills"),
        [
          {
            value: 24,
            evidence: [
              {
                matchId: RiotMatchIdSchema.parse("NA1_5100000001"),
                gameEndAt: new Date(sameTs - 60_000).toISOString(),
                value: 24,
                holder: hallHolderFor(aliceAccount),
              },
            ],
          },
        ],
      ],
    ]);

    const result = await calculateHallStandings({
      accounts,
      targetCellKeys: new Set([hallCellKey("ranked_sr", "kills")]),
      recordIds: ["kills"],
      before: { gameEndMs: sameTs, matchId: matchB.metadata.matchId },
      initial: legacyInitial,
    });

    expect(result.get(hallCellKey("ranked_sr", "kills"))).toEqual([
      expect.objectContaining({ value: 24 }),
      expect.objectContaining({ value: 19 }),
    ]);
  });
});
