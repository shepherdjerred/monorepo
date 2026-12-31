import { activatePendingDares } from "#src/dares/lifecycle/dare-activation.ts";
import {
  createTrackedTestPlayer,
  leagueTestDiscordId,
  leagueTestPuuid,
} from "#src/testing/league-fixtures.ts";
import {
  createTestDatabase,
  dropTestDatabase,
} from "#src/testing/test-database.ts";
import { testChannelId, testGuildId } from "#src/testing/test-ids.ts";
import {
  DareSqlCompilationSchema,
  DareSqlEvidenceSchema,
  PlayerIdSchema,
  type DareActivation,
  type DareTargetBinding,
} from "@scout-for-lol/data";
import { afterAll, beforeEach, describe, expect, test } from "vitest";

const database = createTestDatabase("dare_activation_v3");
const db = database.prisma;
const SERVER = testGuildId("731");
const CHANNEL = testChannelId("732");
const CHALLENGER = leagueTestDiscordId(71);
const TARGET = leagueTestDiscordId(72);
const PUUID = leagueTestPuuid(71);
const LATER_PUUID = leagueTestPuuid(72);
const NOW = new Date("2026-09-03T12:00:00.000Z");
const HASH = "b".repeat(64);

function compilation(activation: DareActivation) {
  return DareSqlCompilationSchema.parse({
    compilerVersion: "dare-scoutql-3",
    canonicalSql: "SELECT FALSE AS achieved",
    immutableAst: "{}",
    queryHash: HASH,
    maxEligibleGames: 100,
    facts: {
      cteCount: 0,
      joinedRelations: 0,
      predicates: 0,
      maxExpressionDepth: 1,
      physicalSources: ["match_participants"],
      functions: [],
      targetKeys: ["T1"],
    },
    resultStructure: { gameSets: [] },
    finality: "deadline_only",
    competition: { kind: "standard" },
    activation,
  });
}

async function seedActivatingDare(
  activation: DareActivation,
  requestedAt = NOW,
  puuids = [PUUID],
) {
  const playerId = PlayerIdSchema.parse(
    await createTrackedTestPlayer(db, {
      alias: "Activation Player",
      serverId: SERVER,
      discordId: TARGET,
      accounts: puuids,
      creatorDiscordId: CHALLENGER,
      createdAt: new Date("2026-01-01T00:00:00.000Z"),
    }),
  );
  const target: DareTargetBinding = {
    key: "T1",
    discordId: TARGET,
    playerId,
    alias: "Activation Player",
    accounts: puuids.map((puuid) => ({
      puuid,
      trackingStartedAt: "2026-01-01T00:00:00.000Z",
    })),
  };
  return await db.dare.create({
    data: {
      serverId: SERVER,
      channelId: CHANNEL,
      challengerDiscordId: CHALLENGER,
      dareState: "activating",
      currentRevision: 1,
      publishedRevision: 1,
      revisions: {
        create: {
          revision: 1,
          originalText: "Gain rank",
          canonicalScoutQl: "SELECT FALSE AS achieved",
          compiledPlan: JSON.stringify(compilation(activation)),
          scoutQlImmutableAst: "{}",
          scoutQlPlanHash: HASH,
          compilerVersion: "dare-scoutql-3",
          evaluatorVersion: "dare-evaluator-3",
          targetsJson: JSON.stringify([target]),
          deadlineSpecJson: JSON.stringify({ kind: "relative", days: 7 }),
          plainLanguage: "Gain rank",
          semanticProofPlan: "Compare normalized LP.",
        },
      },
      targets: {
        create: {
          targetKey: target.key,
          discordId: TARGET,
          playerId,
          alias: target.alias,
          accounts: JSON.stringify(target.accounts),
          acceptedAt: requestedAt,
        },
      },
      activation: {
        create: {
          revision: 1,
          requestedAt,
          nextAttemptAt: requestedAt,
        },
      },
    },
  });
}

const NO_SQL_EVIDENCE = DareSqlEvidenceSchema.parse({
  achieved: false,
  results: [],
  targetDependencies: ["T1"],
  coverage: "not_required",
  sourceMatchIds: [],
  queryHash: HASH,
});

beforeEach(async () => {
  await db.dare.deleteMany();
  await db.account.deleteMany();
  await db.player.deleteMany();
});

afterAll(async () => {
  await dropTestDatabase(db, database.dbPath);
});

describe("Dare activation worker", () => {
  test("freezes rank, then starts eligibility and the deadline", async () => {
    const dare = await seedActivatingDare({
      kind: "rank",
      queue: "solo",
      goal: { kind: "gain", normalizedLp: 100 },
    });
    const target = await db.dareTarget.findFirstOrThrow({
      where: { dareId: dare.id, targetKey: "T1" },
    });
    await db.account.create({
      data: {
        alias: "Linked after publishing",
        puuid: LATER_PUUID,
        region: "AMERICA_NORTH",
        playerId: target.playerId,
        serverId: SERVER,
        creatorDiscordId: CHALLENGER,
        createdTime: NOW,
        updatedTime: NOW,
      },
    });
    const requestedPuuids: string[] = [];
    await expect(
      activatePendingDares(
        {
          prismaClient: db,
          getRank: async (puuid) => {
            requestedPuuids.push(puuid);
            return {
              status: "available",
              ranks: {
                solo: {
                  tier: "gold",
                  division: 4,
                  lp: 20,
                  wins: 4,
                  losses: 3,
                },
                flex: undefined,
                ranked5s: undefined,
              },
            };
          },
          executeSql: async () => NO_SQL_EVIDENCE,
          clock: () => NOW,
        },
        NOW,
      ),
    ).resolves.toEqual({ activated: 1, voided: 0, retrying: 0 });
    expect(requestedPuuids).toEqual([PUUID]);
    const stored = await db.dare.findUniqueOrThrow({
      where: { id: dare.id },
      include: { activation: true },
    });
    expect(stored).toMatchObject({
      dareState: "active",
      activatedAt: NOW,
      deadlineAt: new Date("2026-09-10T12:00:00.000Z"),
      activation: { attemptCount: 1, completedAt: NOW, errorCode: null },
    });
    expect(JSON.parse(stored.contractJson ?? "null")).toMatchObject({
      activationAt: NOW.toISOString(),
      activationSnapshot: {
        targets: [{ targetKey: "T1", sourcePuuid: PUUID }],
      },
    });
  });

  test("persists a retry without activating after a transient Riot failure", async () => {
    const dare = await seedActivatingDare({
      kind: "rank",
      queue: "solo",
      goal: { kind: "gain", normalizedLp: 100 },
    });
    await expect(
      activatePendingDares(
        {
          prismaClient: db,
          getRank: async () => ({ status: "error" }),
          executeSql: async () => NO_SQL_EVIDENCE,
          clock: () => NOW,
        },
        NOW,
      ),
    ).resolves.toEqual({ activated: 0, voided: 0, retrying: 1 });
    const stored = await db.dare.findUniqueOrThrow({
      where: { id: dare.id },
      include: { activation: true },
    });
    expect(stored).toMatchObject({
      dareState: "activating",
      activatedAt: null,
      deadlineAt: null,
      activation: {
        attemptCount: 1,
        errorCode: "source_unavailable",
        nextAttemptAt: new Date("2026-09-03T12:05:00.000Z"),
      },
    });
  });

  test("voids an unranked target and a snapshot that cannot finish in 24 hours", async () => {
    const unranked = await seedActivatingDare({
      kind: "rank",
      queue: "flex",
      goal: { kind: "reach", tier: "silver", division: 4 },
    });
    await activatePendingDares(
      {
        prismaClient: db,
        getRank: async () => ({
          status: "available",
          ranks: { solo: undefined, flex: undefined, ranked5s: undefined },
        }),
        executeSql: async () => NO_SQL_EVIDENCE,
        clock: () => NOW,
      },
      NOW,
    );
    expect(
      await db.dare.findUniqueOrThrow({ where: { id: unranked.id } }),
    ).toMatchObject({ dareState: "voided", voidReason: "target_unavailable" });

    await db.account.deleteMany();
    await db.player.deleteMany();
    const timedOut = await seedActivatingDare(
      {
        kind: "rank",
        queue: "solo",
        goal: { kind: "gain", normalizedLp: 10 },
      },
      new Date(NOW.getTime() - 24 * 60 * 60 * 1000),
    );
    await activatePendingDares(
      {
        prismaClient: db,
        getRank: async () => ({ status: "error" }),
        executeSql: async () => NO_SQL_EVIDENCE,
        clock: () => NOW,
      },
      NOW,
    );
    expect(
      await db.dare.findUniqueOrThrow({ where: { id: timedOut.id } }),
    ).toMatchObject({ dareState: "voided", voidReason: "activation_timeout" });
  });
});

describe("a rank Dare asked for during Riot's yearly reset", () => {
  test("waits for ranked to open again on the target's server", async () => {
    const closed = new Date("2027-01-07T12:00:00.000Z");
    const dare = await seedActivatingDare(
      {
        kind: "rank",
        queue: "solo",
        goal: { kind: "gain", normalizedLp: 10 },
      },
      closed,
    );
    await expect(
      activatePendingDares(
        {
          prismaClient: db,
          getRank: async () => {
            throw new Error("Riot must not be asked while ranked is closed");
          },
          executeSql: async () => NO_SQL_EVIDENCE,
          clock: () => closed,
        },
        closed,
      ),
    ).resolves.toEqual({ activated: 0, voided: 0, retrying: 1 });
    expect(
      await db.dare.findUniqueOrThrow({ where: { id: dare.id } }),
    ).toMatchObject({ dareState: "activating" });
  });

  test("gets its day from the last server's opening when the wait is longer", async () => {
    const requestedAt = new Date("2027-01-06T13:00:00.000Z");
    const servers = [
      { puuid: PUUID, region: "OCEANIA" },
      { puuid: LATER_PUUID, region: "EU_WEST" },
      { puuid: leagueTestPuuid(73), region: "AMERICA_NORTH" },
    ] as const;
    const dare = await seedActivatingDare(
      {
        kind: "rank",
        queue: "solo",
        goal: { kind: "reach", tier: "silver", division: 4 },
      },
      requestedAt,
      servers.map(({ puuid }) => puuid),
    );
    for (const { puuid, region } of servers) {
      await db.account.updateMany({ where: { puuid }, data: { region } });
    }
    const checkAt = async (at: string) => {
      const now = new Date(at);
      return await activatePendingDares(
        {
          prismaClient: db,
          getRank: async () => ({ status: "error" }),
          executeSql: async () => NO_SQL_EVIDENCE,
          clock: () => now,
        },
        now,
      );
    };
    const retried = { activated: 0, voided: 0, retrying: 1 };

    // North America opens at 20:00 on January 7, 31 hours after the request.
    await expect(checkAt("2027-01-07T19:00Z")).resolves.toEqual(retried);
    await expect(checkAt("2027-01-08T19:45Z")).resolves.toEqual(retried);
    await expect(checkAt("2027-01-08T20:00Z")).resolves.toMatchObject({
      voided: 1,
    });
    expect(
      await db.dare.findUniqueOrThrow({ where: { id: dare.id } }),
    ).toMatchObject({ dareState: "voided", voidReason: "activation_timeout" });
  });
});
