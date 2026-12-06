import { DiscordGuildIdSchema } from "@scout-for-lol/domain/identity/discord.ts";
import {
  RiotMatchIdSchema,
  type RiotMatchId,
} from "@scout-for-lol/domain/identity/brands.ts";
import type { LeaguePuuid } from "@scout-for-lol/domain/identity/league-account.ts";
import { afterAll, beforeEach, describe, expect, test, vi } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  ChallengeComparisonOperatorSchema,
  ChallengeContractV1Schema,
  ChallengeEvidenceMatchSchema,
  ChallengeNumericFieldSchema,
  TIMELINE_EVENT_LAKE_COLUMNS,
  TIMELINE_EVENT_PARTICIPANT_LAKE_COLUMNS,
  evaluateChallengeContract,
  type ChallengeContractV1,
  type ChallengeEvidenceMatch,
  type ChallengeMatchPredicate,
  type ChallengeProgressGoal,
  type TimelineCoverageLakeRow,
  type TimelineEventParticipantLakeRow,
} from "@scout-for-lol/data";
import {
  createTestDatabase,
  dropTestDatabase,
  testDatabaseModule,
} from "#src/testing/test-database.ts";
import type { DuckDBSession } from "#src/reports/duckdb/instance.ts";
import { testEventRow } from "#src/testing/report-lake/test-timeline-rows.ts";
import { testPuuid } from "#src/testing/test-ids.ts";

const lakeDir = await mkdtemp(path.join(tmpdir(), "scout-challenge-parity-"));
const serverId = DiscordGuildIdSchema.parse("815637401011914312");
const puuidA = testPuuid("challenge-parity-a");
const puuidB = testPuuid("challenge-parity-b");
const { prisma, dbPath } = createTestDatabase("challenge-duckdb-parity");
vi.mock("#src/database/index.ts", async () => await testDatabaseModule(prisma));

const { resetTestLake, writeTestLake } =
  await import("#src/testing/report-lake/test-report-lake.ts");
const { withDuckDBConnection } =
  await import("#src/reports/duckdb/instance.ts");
const { CHALLENGE_MATCH_RELATION_COLUMNS, materializeContractRelation } =
  await import("#src/reports/duckdb/contracts/match-contract-runtime.ts");
const {
  evaluateChallengeContractInDuckDb,
  evaluateChallengeContractInSession,
} = await import("#src/progression/challenges/duckdb-evaluator.ts");
const { fetchChallengeEvidence } =
  await import("#src/progression/challenges/evidence.ts");

const SELECTED_PERIOD = {
  startAt: "2026-08-01T00:00:00.000Z",
  endAt: "2026-08-31T23:59:59.000Z",
} as const;

type SyntheticRow = {
  readonly puuid: LeaguePuuid;
  readonly match: ChallengeEvidenceMatch;
};

function makeContract(
  matchPredicate: ChallengeMatchPredicate,
  progressGoal: ChallengeProgressGoal,
): ChallengeContractV1 {
  return ChallengeContractV1Schema.parse({
    version: 1,
    evaluatorVersion: "challenge-evaluator-1",
    title: "Parity contract",
    summary: "Parity verification contract",
    explanation: ["Verify exact DuckDB parity."],
    matchPredicate,
    progressGoal,
  });
}

function makeEvidence(
  overrides: Partial<ChallengeEvidenceMatch> & {
    matchId: RiotMatchId;
    gameEndAt: string;
  },
): ChallengeEvidenceMatch {
  return ChallengeEvidenceMatchSchema.parse({
    queue: "solo",
    championId: 103,
    championName: "Ahri",
    role: "MIDDLE",
    win: true,
    placement: null,
    kills: 8,
    deaths: 3,
    assists: 7,
    creep_score: 210,
    gold_earned: 13_500,
    vision_score: 28,
    champion_damage: 26_000,
    damage_taken: 18_000,
    damage_mitigated: 9500,
    teammate_healing: 1200,
    wards_cleared: 5,
    objective_damage: 6400,
    turret_damage: 3800,
    crowd_control_time: 24,
    longest_life: 620,
    total_time_dead: 95,
    timelineEvidenceAvailable: true,
    timelineEventCounts: {},
    ...overrides,
  });
}

async function insertSyntheticTimelineEvents(
  session: DuckDBSession,
  row: SyntheticRow,
  startSequence: number,
): Promise<number> {
  let sequence = startSequence;
  for (const [eventType, roleCounts] of Object.entries(
    row.match.timelineEventCounts,
  )) {
    for (const [role, count = 0] of Object.entries(roleCounts)) {
      for (let i = 0; i < count; i += 1) {
        sequence += 1;
        const eventId = `${row.match.matchId}:ev:${sequence.toString()}`;
        await session.run(
          `INSERT INTO timeline_events (match_id, month, observed_at, event_id, frame_index, event_index, frame_timestamp_ms, event_timestamp_ms, event_type)
           VALUES (?, '2026-08', '2026-08-20 12:30:00.000', ?, 1, ?, 60000, 60000, ?)`,
          [row.match.matchId, eventId, sequence, eventType],
        );
        await session.run(
          `INSERT INTO timeline_event_participants (match_id, month, observed_at, event_id, participant_id, puuid, role, role_index)
           VALUES (?, '2026-08', '2026-08-20 12:30:00.000', ?, 1, ?, ?, 0)`,
          [row.match.matchId, eventId, row.puuid, role],
        );
        // Duplicate role_index for the same event_id verifies COUNT(DISTINCT event_id) parity.
        if (i === 0) {
          await session.run(
            `INSERT INTO timeline_event_participants (match_id, month, observed_at, event_id, participant_id, puuid, role, role_index)
             VALUES (?, '2026-08', '2026-08-20 12:30:00.000', ?, 1, ?, ?, 1)`,
            [row.match.matchId, eventId, row.puuid, role],
          );
        }
      }
    }
  }
  return sequence;
}

async function seedSyntheticSession(
  session: DuckDBSession,
  rows: readonly SyntheticRow[],
): Promise<void> {
  await materializeContractRelation(
    session,
    "challenge_matches",
    undefined,
    CHALLENGE_MATCH_RELATION_COLUMNS,
  );
  await materializeContractRelation(
    session,
    "timeline_events",
    undefined,
    TIMELINE_EVENT_LAKE_COLUMNS,
  );
  await materializeContractRelation(
    session,
    "timeline_event_participants",
    undefined,
    TIMELINE_EVENT_PARTICIPANT_LAKE_COLUMNS,
  );

  let eventSequence = 0;
  for (const row of rows) {
    const m = row.match;
    const gameEndMs = new Date(m.gameEndAt).getTime();
    await session.run(
      `INSERT INTO challenge_matches VALUES (
        ?, ?, to_timestamp(? / 1000.0), ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
      )`,
      [
        m.matchId,
        row.puuid,
        gameEndMs,
        gameEndMs,
        m.queue,
        m.championId,
        m.role,
        m.win,
        m.placement,
        m.kills,
        m.deaths,
        m.assists,
        m.creep_score,
        m.gold_earned,
        m.vision_score,
        m.champion_damage,
        m.damage_taken,
        m.damage_mitigated,
        m.teammate_healing,
        m.wards_cleared,
        m.objective_damage,
        m.turret_damage,
        m.crowd_control_time,
        m.longest_life,
        m.total_time_dead,
        m.timelineEvidenceAvailable,
      ],
    );
    eventSequence = await insertSyntheticTimelineEvents(
      session,
      row,
      eventSequence,
    );
  }
}

async function assertBatchSessionParity(
  rows: readonly SyntheticRow[],
  contracts: readonly ChallengeContractV1[],
): Promise<ReturnType<typeof evaluateChallengeContract>[]> {
  const ordered = rows.toSorted(
    (left, right) =>
      left.match.gameEndAt.localeCompare(right.match.gameEndAt) ||
      left.match.matchId.localeCompare(right.match.matchId) ||
      left.puuid.localeCompare(right.puuid),
  );
  const expectedThrough = ordered.at(-1)?.match.gameEndAt ?? null;
  const results: ReturnType<typeof evaluateChallengeContract>[] = [];

  await withDuckDBConnection(async (session) => {
    await seedSyntheticSession(session, rows);
    for (const contract of contracts) {
      const expected = evaluateChallengeContract(
        contract,
        ordered.map((row) => row.match),
        SELECTED_PERIOD,
      );
      const actual = await evaluateChallengeContractInSession(
        session,
        contract,
        SELECTED_PERIOD,
      );
      expect(actual.progress).toEqual(expected.progress);
      expect(actual.coverage).toEqual(expected.coverage);
      expect(actual.evaluatedThroughAt?.toISOString() ?? null).toBe(
        expectedThrough,
      );
      results.push(expected);
    }
  });
  return results;
}

const RICH_DATASET: readonly SyntheticRow[] = [
  {
    puuid: puuidA,
    match: makeEvidence({
      matchId: RiotMatchIdSchema.parse("NA1_9600000001"),
      gameEndAt: "2026-08-10T10:00:00.000Z",
      queue: "solo",
      championId: 103,
      championName: "Ahri",
      role: "MIDDLE",
      win: true,
      placement: null,
      kills: 10,
      deaths: 2,
      assists: 8,
      creep_score: 220,
      gold_earned: 14_000,
      vision_score: 30,
      champion_damage: 32_000,
      damage_taken: 15_000,
      damage_mitigated: 8000,
      teammate_healing: 500,
      wards_cleared: 4,
      objective_damage: 8500,
      turret_damage: 4200,
      crowd_control_time: 18,
      longest_life: 700,
      total_time_dead: 60,
      timelineEvidenceAvailable: true,
      timelineEventCounts: {
        CHAMPION_KILL: { killer: 4, victim: 1, assist: 3 },
        ELITE_MONSTER_KILL: { killer: 1 },
      },
    }),
  },
  {
    puuid: puuidA,
    match: makeEvidence({
      matchId: RiotMatchIdSchema.parse("NA1_9600000002"),
      gameEndAt: "2026-08-10T11:00:00.000Z",
      queue: "flex",
      championId: 222,
      championName: "Jinx",
      role: "BOTTOM",
      win: true,
      placement: null,
      kills: 6,
      deaths: 4,
      assists: 9,
      creep_score: 260,
      gold_earned: 15_500,
      vision_score: 20,
      champion_damage: 38_000,
      damage_taken: 19_000,
      damage_mitigated: 6500,
      teammate_healing: 0,
      wards_cleared: 2,
      objective_damage: 12_000,
      turret_damage: 9000,
      crowd_control_time: 12,
      longest_life: 480,
      total_time_dead: 140,
      timelineEvidenceAvailable: false,
      timelineEventCounts: {},
    }),
  },
  {
    puuid: puuidA,
    match: makeEvidence({
      matchId: RiotMatchIdSchema.parse("NA1_9600000003"),
      gameEndAt: "2026-08-10T12:00:00.000Z",
      queue: "arena",
      championId: 86,
      championName: "Garen",
      role: "UNKNOWN",
      win: true,
      placement: 1,
      kills: 7,
      deaths: 3,
      assists: 5,
      creep_score: 0,
      gold_earned: 11_000,
      vision_score: 0,
      champion_damage: 24_000,
      damage_taken: 28_000,
      damage_mitigated: 21_000,
      teammate_healing: 200,
      wards_cleared: 0,
      objective_damage: 0,
      turret_damage: 0,
      crowd_control_time: 15,
      longest_life: 320,
      total_time_dead: 80,
      timelineEvidenceAvailable: true,
      timelineEventCounts: {
        CHAMPION_KILL: { killer: 2, victim: 0 },
      },
    }),
  },
  {
    puuid: puuidA,
    match: makeEvidence({
      matchId: RiotMatchIdSchema.parse("NA1_9600000004"),
      gameEndAt: "2026-08-10T13:00:00.000Z",
      queue: "arena",
      championId: 86,
      championName: "Garen",
      role: "UNKNOWN",
      win: false,
      placement: 5,
      kills: 2,
      deaths: 6,
      assists: 2,
      creep_score: 0,
      gold_earned: 9000,
      vision_score: 0,
      champion_damage: 12_000,
      damage_taken: 22_000,
      damage_mitigated: 14_000,
      teammate_healing: 0,
      wards_cleared: 0,
      objective_damage: 0,
      turret_damage: 0,
      crowd_control_time: 6,
      longest_life: 180,
      total_time_dead: 190,
      timelineEvidenceAvailable: true,
      timelineEventCounts: {
        CHAMPION_KILL: { killer: 0, victim: 3 },
      },
    }),
  },
  {
    puuid: puuidB,
    match: makeEvidence({
      matchId: RiotMatchIdSchema.parse("NA1_9600000005"),
      gameEndAt: "2026-08-10T14:00:00.000Z",
      queue: "aram",
      championId: 37,
      championName: "Sona",
      role: "UTILITY",
      win: true,
      placement: null,
      kills: 3,
      deaths: 5,
      assists: 28,
      creep_score: 35,
      gold_earned: 12_200,
      vision_score: 4,
      champion_damage: 16_000,
      damage_taken: 14_000,
      damage_mitigated: 11_000,
      teammate_healing: 9800,
      wards_cleared: 1,
      objective_damage: 2500,
      turret_damage: 1600,
      crowd_control_time: 42,
      longest_life: 410,
      total_time_dead: 110,
      timelineEvidenceAvailable: true,
      timelineEventCounts: {
        CHAMPION_KILL: { killer: 1, assist: 12 },
      },
    }),
  },
];

const STREAK_DATASET: readonly SyntheticRow[] = [
  {
    puuid: puuidA,
    match: makeEvidence({
      matchId: RiotMatchIdSchema.parse("NA1_9700000001"),
      gameEndAt: "2026-08-11T10:00:00.000Z",
      win: true,
    }),
  },
  {
    puuid: puuidA,
    match: makeEvidence({
      matchId: RiotMatchIdSchema.parse("NA1_9700000002"),
      gameEndAt: "2026-08-11T10:00:00.000Z",
      win: true,
    }),
  },
  {
    puuid: puuidA,
    match: makeEvidence({
      matchId: RiotMatchIdSchema.parse("NA1_9700000003"),
      gameEndAt: "2026-08-11T10:00:00.000Z",
      win: false,
    }),
  },
  {
    puuid: puuidA,
    match: makeEvidence({
      matchId: RiotMatchIdSchema.parse("NA1_9700000004"),
      gameEndAt: "2026-08-11T11:00:00.000Z",
      win: true,
    }),
  },
  {
    puuid: puuidB,
    match: makeEvidence({
      matchId: RiotMatchIdSchema.parse("NA1_9700000004"),
      gameEndAt: "2026-08-11T11:00:00.000Z",
      win: true,
    }),
  },
  {
    puuid: puuidA,
    match: makeEvidence({
      matchId: RiotMatchIdSchema.parse("NA1_9700000005"),
      gameEndAt: "2026-08-11T12:00:00.000Z",
      win: true,
      timelineEvidenceAvailable: false,
    }),
  },
  {
    puuid: puuidA,
    match: makeEvidence({
      matchId: RiotMatchIdSchema.parse("NA1_9700000006"),
      gameEndAt: "2026-08-11T13:00:00.000Z",
      win: false,
    }),
  },
  {
    puuid: puuidA,
    match: makeEvidence({
      matchId: RiotMatchIdSchema.parse("NA1_9700000007"),
      gameEndAt: "2026-08-11T14:00:00.000Z",
      win: true,
      timelineEventCounts: { CHAMPION_KILL: { killer: 1 } },
    }),
  },
];

async function seedEndToEndLake(): Promise<void> {
  const m1 = RiotMatchIdSchema.parse("NA1_9800000001");
  const m2Remake = RiotMatchIdSchema.parse("NA1_9800000002");
  const m3 = RiotMatchIdSchema.parse("NA1_9800000003");
  const m4Arena = RiotMatchIdSchema.parse("NA1_9800000004");

  await prisma.matchEvidenceAdmission.createMany({
    data: [m1, m2Remake, m3, m4Arena].map((riotMatchId) => ({
      riotMatchId,
      policy: "FULL",
      reason: "legacy-live",
      firstDiscoveredAt: new Date("2026-08-20T12:00:00Z"),
      completedAt: new Date("2026-08-20T12:00:00Z"),
    })),
  });

  const coverage: TimelineCoverageLakeRow = {
    match_id: m1,
    month: "2026-08",
    observed_at: "2026-08-20 12:30:00.000",
    coverage_state: "complete",
    data_version: "2",
    frame_interval_ms: 60_000,
    frame_count: 2,
    event_count: 1,
    participant_count: 1,
    first_frame_timestamp_ms: 0,
    last_frame_timestamp_ms: 60_000,
  };
  const eventRow = testEventRow(new Date("2026-08-20T12:30:00.000Z"), {
    match_id: m1,
    event_id: `${m1}:kill:1`,
    frame_index: 1,
    frame_timestamp_ms: 120_000,
    event_timestamp_ms: 120_000,
    event_type: "CHAMPION_KILL",
    participant_id: 1,
    killer_id: 1,
    victim_id: 2,
    position_x: 100,
    position_y: 200,
    team_id: 100,
    killer_team_id: 100,
  });
  const eventParticipant: TimelineEventParticipantLakeRow = {
    match_id: m1,
    month: "2026-08",
    observed_at: "2026-08-20 12:30:00.000",
    event_id: `${m1}:kill:1`,
    participant_id: 1,
    puuid: puuidA,
    role: "killer",
    role_index: 0,
  };

  await writeTestLake(lakeDir, {
    serverId,
    matchFacts: [
      {
        playerId: 1,
        playerAlias: "Alpha",
        matchId: m1,
        puuid: puuidA,
        queue: "solo",
        win: true,
        surrendered: false,
        kills: 9,
        deaths: 2,
        assists: 7,
        championId: 103,
        championName: "Ahri",
        teamPosition: "MIDDLE",
        gameCreationAt: new Date("2026-08-20T10:00:00.000Z"),
      },
      {
        playerId: 1,
        playerAlias: "Alpha",
        matchId: m2Remake,
        puuid: puuidA,
        queue: "solo",
        win: false,
        surrendered: true,
        earlySurrendered: true,
        kills: 0,
        deaths: 0,
        assists: 0,
        championId: 103,
        championName: "Ahri",
        teamPosition: "MIDDLE",
        gameCreationAt: new Date("2026-08-20T11:00:00.000Z"),
      },
      {
        playerId: 1,
        playerAlias: "Alpha",
        matchId: m3,
        puuid: puuidA,
        queue: "solo",
        win: true,
        surrendered: false,
        kills: 5,
        deaths: 1,
        assists: 11,
        championId: 222,
        championName: "Jinx",
        teamPosition: "BOTTOM",
        gameCreationAt: new Date("2026-08-20T12:00:00.000Z"),
      },
      {
        playerId: 1,
        playerAlias: "Alpha",
        matchId: m4Arena,
        puuid: puuidA,
        queue: "arena",
        win: true,
        surrendered: false,
        kills: 4,
        deaths: 2,
        assists: 3,
        championId: 86,
        championName: "Garen",
        subteamPlacement: 1,
        teamPosition: "",
        gameCreationAt: new Date("2026-08-20T13:00:00.000Z"),
      },
    ],
    timelineCoverage: [coverage],
    timelineEvents: [eventRow],
    timelineEventParticipants: [eventParticipant],
  });
}

beforeEach(async () => {
  await resetTestLake(lakeDir);
  await prisma.matchEvidenceAdmission.deleteMany();
});

afterAll(async () => {
  await dropTestDatabase(prisma, dbPath);
  await rm(lakeDir, { recursive: true, force: true });
});

describe("DuckDB challenge evaluator predicate parity", () => {
  test("matches TS evaluator across every numeric field and every comparison operator", async () => {
    const thresholds: Record<
      (typeof ChallengeNumericFieldSchema.options)[number],
      number
    > = {
      kills: 6,
      deaths: 3.5,
      assists: 8,
      creep_score: 210,
      gold_earned: 13_000,
      vision_score: 20,
      champion_damage: 24_000,
      damage_taken: 18_000,
      damage_mitigated: 11_000,
      teammate_healing: 500,
      wards_cleared: 2,
      objective_damage: 2500,
      turret_damage: 3800,
      crowd_control_time: 18,
      longest_life: 410,
      total_time_dead: 110,
      placement: 2,
    };

    const contracts: ChallengeContractV1[] = [];
    for (const field of ChallengeNumericFieldSchema.options) {
      for (const operator of ChallengeComparisonOperatorSchema.options) {
        contracts.push(
          makeContract(
            { kind: "numeric", field, operator, threshold: thresholds[field] },
            {
              kind: "all",
              goals: [
                { kind: "count", target: 2 },
                { kind: "sum", field, target: 1 },
                { kind: "maximum", field, target: 1 },
              ],
            },
          ),
        );
      }
    }
    await assertBatchSessionParity(RICH_DATASET, contracts);
  });

  test("matches TS evaluator for result, queue_in, champion_in, role_in, and boolean combinators", async () => {
    const predicates: ChallengeMatchPredicate[] = [
      { kind: "result", result: "win" },
      { kind: "result", result: "loss" },
      { kind: "queue_in", queues: ["solo", "arena"] },
      { kind: "champion_in", championIds: [103, 86] },
      { kind: "role_in", roles: ["MIDDLE", "UNKNOWN"] },
      {
        kind: "all",
        predicates: [
          { kind: "result", result: "win" },
          {
            kind: "any",
            predicates: [
              { kind: "queue_in", queues: ["solo"] },
              {
                kind: "numeric",
                field: "placement",
                operator: "eq",
                threshold: 1,
              },
            ],
          },
        ],
      },
      {
        kind: "not",
        predicate: {
          kind: "numeric",
          field: "placement",
          operator: "gt",
          threshold: 2,
        },
      },
      {
        kind: "not",
        predicate: {
          kind: "any",
          predicates: [
            { kind: "result", result: "loss" },
            {
              kind: "numeric",
              field: "placement",
              operator: "gt",
              threshold: 1,
            },
          ],
        },
      },
      {
        kind: "any",
        predicates: [
          { kind: "result", result: "win" },
          {
            kind: "numeric",
            field: "placement",
            operator: "eq",
            threshold: 1,
          },
        ],
      },
    ];

    await assertBatchSessionParity(
      RICH_DATASET,
      predicates.map((predicate) =>
        makeContract(predicate, { kind: "count", target: 2 }),
      ),
    );
  });

  test("matches TS evaluator for timeline_event_count, NOT/ANY missing-timeline guards, and coverage", async () => {
    const predicates: ChallengeMatchPredicate[] = [
      {
        kind: "timeline_event_count",
        eventType: "CHAMPION_KILL",
        role: "killer",
        operator: "gte",
        threshold: 2,
      },
      {
        kind: "timeline_event_count",
        eventType: "CHAMPION_KILL",
        role: "victim",
        operator: "eq",
        threshold: 0,
      },
      {
        kind: "all",
        predicates: [
          {
            kind: "timeline_event_count",
            eventType: "CHAMPION_KILL",
            role: "killer",
            operator: "gte",
            threshold: 1,
          },
          {
            kind: "timeline_event_count",
            eventType: "ELITE_MONSTER_KILL",
            role: "killer",
            operator: "eq",
            threshold: 1,
          },
        ],
      },
      {
        kind: "not",
        predicate: {
          kind: "timeline_event_count",
          eventType: "CHAMPION_KILL",
          role: "victim",
          operator: "gte",
          threshold: 2,
        },
      },
      {
        kind: "any",
        predicates: [
          { kind: "result", result: "win" },
          {
            kind: "timeline_event_count",
            eventType: "ELITE_MONSTER_KILL",
            role: "killer",
            operator: "gte",
            threshold: 1,
          },
        ],
      },
    ];

    const results = await assertBatchSessionParity(
      RICH_DATASET,
      predicates.map((predicate) =>
        makeContract(predicate, { kind: "count", target: 1 }),
      ),
    );
    for (const result of results) {
      expect(result.coverage.missingTimelineEvidence).toBe(1);
    }
  });
});

describe("DuckDB challenge evaluator goal and lake parity", () => {
  test("matches TS evaluator for distinct goals across all dimensions and explicit_values", async () => {
    const goals: ChallengeProgressGoal[] = [
      {
        kind: "distinct",
        dimension: "champions",
        explicitField: null,
        target: 2,
        catalog: null,
        requiredValues: [
          { value: "86", label: "Garen" },
          { value: "103", label: "Ahri" },
          { value: "99", label: "Lux" },
        ],
      },
      {
        kind: "distinct",
        dimension: "roles",
        explicitField: null,
        target: 2,
        catalog: null,
        requiredValues: [
          { value: "MIDDLE", label: "Mid" },
          { value: "UNKNOWN", label: "Unknown" },
          { value: "TOP", label: "Top" },
        ],
      },
      {
        kind: "distinct",
        dimension: "queues",
        explicitField: null,
        target: 3,
        catalog: null,
        requiredValues: [
          { value: "solo", label: "Ranked Solo" },
          { value: "arena", label: "Arena" },
          { value: "aram", label: "ARAM" },
          { value: "normal", label: "Normal" },
        ],
      },
      {
        kind: "distinct",
        dimension: "explicit_values",
        explicitField: "champion",
        target: 2,
        catalog: null,
        requiredValues: [
          { value: "37", label: "Sona" },
          { value: "222", label: "Jinx" },
        ],
      },
      {
        kind: "distinct",
        dimension: "explicit_values",
        explicitField: "role",
        target: 1,
        catalog: null,
        requiredValues: [
          { value: "UTILITY", label: "Support" },
          { value: "JUNGLE", label: "Jungle" },
        ],
      },
      {
        kind: "distinct",
        dimension: "explicit_values",
        explicitField: "queue",
        target: 2,
        catalog: null,
        requiredValues: [
          { value: "flex", label: "Flex" },
          { value: "aram", label: "ARAM" },
        ],
      },
    ];

    await assertBatchSessionParity(RICH_DATASET, [
      makeContract({ kind: "result", result: "win" }, { kind: "all", goals }),
    ]);
  });

  test("matches TS evaluator for consecutive_streak with gaps, islands, ties, and missing timelines", async () => {
    const [winStreak, timelineStreak] = await assertBatchSessionParity(
      STREAK_DATASET,
      [
        makeContract(
          { kind: "result", result: "win" },
          { kind: "consecutive_streak", target: 3 },
        ),
        makeContract(
          {
            kind: "all",
            predicates: [
              { kind: "result", result: "win" },
              {
                kind: "timeline_event_count",
                eventType: "CHAMPION_KILL",
                role: "killer",
                operator: "gte",
                threshold: 0,
              },
            ],
          },
          { kind: "consecutive_streak", target: 3 },
        ),
      ],
    );
    expect(winStreak?.progress).toEqual({
      kind: "scalar",
      reducer: "consecutive_streak",
      current: 3,
      target: 3,
      completed: true,
    });
    expect(timelineStreak?.progress).toEqual({
      kind: "scalar",
      reducer: "consecutive_streak",
      current: 2,
      target: 3,
      completed: false,
    });
    expect(timelineStreak?.coverage.missingTimelineEvidence).toBe(1);
  });
});

describe("DuckDB challenge evaluator edge cases and lake parity", () => {
  test("handles empty datasets and rejects unfrozen distinct catalogs identically to TS", async () => {
    const [result] = await assertBatchSessionParity(
      [],
      [
        makeContract(
          { kind: "result", result: "win" },
          {
            kind: "any",
            goals: [
              { kind: "count", target: 1 },
              { kind: "sum", field: "kills", target: 1 },
              { kind: "maximum", field: "kills", target: 0 },
              { kind: "consecutive_streak", target: 1 },
              {
                kind: "distinct",
                dimension: "champions",
                explicitField: null,
                target: 1,
                catalog: null,
                requiredValues: [{ value: "103", label: "Ahri" }],
              },
            ],
          },
        ),
      ],
    );
    expect(result?.progress.completed).toBe(true);
    expect(result?.coverage.evaluatedMatchCount).toBe(0);

    const unfrozen = makeContract(
      { kind: "result", result: "win" },
      {
        kind: "distinct",
        dimension: "champions",
        explicitField: null,
        target: 1,
        catalog: "current_champions",
        requiredValues: [],
      },
    );
    await expect(
      withDuckDBConnection(async (session) => {
        await seedSyntheticSession(session, []);
        return await evaluateChallengeContractInSession(
          session,
          unfrozen,
          SELECTED_PERIOD,
        );
      }),
    ).rejects.toThrow("Challenge distinct catalog must be frozen");
  });

  test("matches fetchChallengeEvidence + evaluateChallengeContract end-to-end against a real test lake", async () => {
    await seedEndToEndLake();
    const startAt = new Date("2026-08-20T00:00:00.000Z");
    const period = { startAt: startAt.toISOString(), endAt: null };
    const contracts: ChallengeContractV1[] = [
      makeContract(
        { kind: "result", result: "win" },
        {
          kind: "all",
          goals: [
            { kind: "consecutive_streak", target: 3 },
            { kind: "sum", field: "kills", target: 15 },
            { kind: "maximum", field: "placement", target: 1 },
            {
              kind: "distinct",
              dimension: "champions",
              explicitField: null,
              target: 3,
              catalog: null,
              requiredValues: [
                { value: "103", label: "Ahri" },
                { value: "222", label: "Jinx" },
                { value: "86", label: "Garen" },
              ],
            },
          ],
        },
      ),
      makeContract(
        {
          kind: "timeline_event_count",
          eventType: "CHAMPION_KILL",
          role: "killer",
          operator: "gte",
          threshold: 1,
        },
        { kind: "count", target: 1 },
      ),
    ];

    const referenceEvidence = await fetchChallengeEvidence({
      puuids: [puuidA],
      startAt,
      lakeDir,
    });
    for (const contract of contracts) {
      const expected = evaluateChallengeContract(
        contract,
        referenceEvidence.evidence.map((entry) => entry.match),
        period,
      );
      const actual = await evaluateChallengeContractInDuckDb({
        contract,
        puuids: [puuidA],
        startAt,
        selectedPeriod: period,
        lakeDir,
      });
      expect(actual.progress).toEqual(expected.progress);
      expect(actual.coverage).toEqual(expected.coverage);
    }
  });
});
