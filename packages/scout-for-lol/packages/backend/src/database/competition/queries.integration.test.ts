import { createCompetitionFixture } from "#src/testing/competition-fixtures.ts";
import { getSeasonFilterTimes } from "#src/testing/season-filter-times.ts";
import { afterAll, beforeEach, describe, expect, test } from "vitest";
import {
  testGuildId,
  testAccountId,
  testChannelId,
} from "#src/testing/test-ids.ts";
import {
  type CreateCompetitionInput,
  cancelCompetition,
  createCompetition,
  getGuildCompetitionById,
  getCompetitionsByServerPaginated,
  getDueCompetitions,
} from "#src/database/competition/queries.ts";
import { ChampionIdSchema, SEASONS } from "@scout-for-lol/data";
import {
  createTestDatabase,
  deleteIfExists,
} from "#src/testing/test-database.ts";

// Create a test database
const { prisma } = createTestDatabase("competition-queries-test");
const mostSoloGamesCriteria: CreateCompetitionInput["criteria"] = {
  type: "MOST_GAMES_PLAYED",
  queues: ["solo"],
};

beforeEach(async () => {
  // Clean up database before each test
  await deleteIfExists(() => prisma.competitionSnapshot.deleteMany());
  await deleteIfExists(() => prisma.competitionParticipant.deleteMany());
  await deleteIfExists(() => prisma.competition.deleteMany());
});
afterAll(async () => {
  await prisma.$disconnect();
});

describe("getDueCompetitions", () => {
  test("returns only enabled, active, due competitions", async () => {
    const now = new Date("2026-08-23T18:00:00.000Z");
    const common: Omit<CreateCompetitionInput, "title" | "scheduledUpdates"> = {
      serverId: testGuildId("123456789012345678"),
      ownerId: testAccountId("987654321098765432"),
      channelId: testChannelId("111222333444555666"),
      description: "Scheduled query test",
      visibility: "OPEN",
      maxParticipants: 50,
      dates: {
        type: "FIXED_DATES",
        startDate: new Date("2026-08-01T00:00:00.000Z"),
        endDate: new Date("2026-09-01T00:00:00.000Z"),
      },
      criteria: mostSoloGamesCriteria,
    };
    const enabled = await createCompetition(prisma, {
      ...common,
      title: "Enabled",
      scheduledUpdates: {
        enabled: true,
        cronExpression: "0 9 * * *",
        timezone: "America/Los_Angeles",
      },
    });
    const disabled = await createCompetition(prisma, {
      ...common,
      title: "Disabled",
    });
    const ended = await createCompetition(prisma, {
      ...common,
      title: "Ended",
      dates: {
        type: "FIXED_DATES",
        startDate: new Date("2026-07-01T00:00:00.000Z"),
        endDate: new Date("2026-08-01T00:00:00.000Z"),
      },
      scheduledUpdates: {
        enabled: true,
        cronExpression: "0 9 * * *",
        timezone: "America/Los_Angeles",
      },
    });
    await prisma.competition.updateMany({
      where: { id: { in: [enabled.id, disabled.id, ended.id] } },
      data: {
        startProcessedAt: new Date("2026-08-01T00:00:00.000Z"),
        nextScheduledUpdateAt: new Date("2026-08-23T17:59:00.000Z"),
      },
    });

    const due = await getDueCompetitions(prisma, now);
    expect(due.map((competition) => competition.id)).toEqual([enabled.id]);
  });
});

// ============================================================================
// createCompetition
// ============================================================================

describe("createCompetition", () => {
  test("creates competition with fixed dates and MOST_GAMES_PLAYED criteria", async () => {
    const now = new Date();
    const startDate = new Date(now.getTime() + 24 * 60 * 60 * 1000);
    const endDate = new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000);

    const input: CreateCompetitionInput = {
      serverId: testGuildId("123456789012345678"),
      ownerId: testAccountId("987654321098765432"),
      channelId: testChannelId("111222333444555666"),
      title: "Test Competition",
      description: "A test competition",
      visibility: "OPEN",
      maxParticipants: 50,
      dates: {
        type: "FIXED_DATES",
        startDate,
        endDate,
      },
      criteria: {
        type: "MOST_GAMES_PLAYED",
        queues: ["solo"],
      },
    };

    const competition = await createCompetition(prisma, input);

    expect(competition.id).toBeGreaterThan(0);
    expect(competition.title).toBe("Test Competition");
    expect(competition.criteria.type).toBe("MOST_GAMES_PLAYED");
    if (competition.criteria.type === "MOST_GAMES_PLAYED") {
      expect(competition.criteria.queues).toEqual(["solo"]);
    }
  });

  test("creates competition with season ID and HIGHEST_RANK criteria", async () => {
    const input: CreateCompetitionInput = {
      serverId: testGuildId("123456789012345678"),
      ownerId: testAccountId("987654321098765432"),
      channelId: testChannelId("111222333444555666"),
      title: "Season Competition",
      description: "Season-based",
      visibility: "INVITE_ONLY",
      maxParticipants: 25,
      dates: {
        type: "SEASON",
        seasonId: "2025_SEASON_3_ACT_1",
      },
      criteria: {
        type: "HIGHEST_RANK",
        aggregation: "MAX",
        queues: ["solo"],
      },
    };

    const competition = await createCompetition(prisma, input);

    expect(competition.seasonId).toBe("2025_SEASON_3_ACT_1");
    // startDate and endDate are transparently populated from season
    const expectedSeason = SEASONS["2025_SEASON_3_ACT_1"];
    expect(competition.startDate).toBeInstanceOf(Date);
    expect(competition.endDate).toBeInstanceOf(Date);
    expect(competition.startDate).toEqual(expectedSeason.startDate);
    expect(competition.endDate).toEqual(expectedSeason.endDate);
  });

  test("criteria round-trips correctly with MOST_WINS_CHAMPION", async () => {
    const input: CreateCompetitionInput = {
      serverId: testGuildId("123456789012345678"),
      ownerId: testAccountId("987654321098765432"),
      channelId: testChannelId("111222333444555666"),
      title: "Champion Competition",
      description: "Test",
      visibility: "OPEN",
      maxParticipants: 50,
      dates: {
        type: "SEASON",
        seasonId: "2025_SEASON_3_ACT_1",
      },
      criteria: {
        type: "MOST_WINS_CHAMPION",
        championId: ChampionIdSchema.parse(157),
        queues: ["solo"],
      },
    };

    const created = await createCompetition(prisma, input);
    const retrieved = await getGuildCompetitionById(
      prisma,
      created.id,
      created.serverId,
    );

    expect(retrieved).not.toBeNull();
    expect(retrieved?.criteria.type).toBe("MOST_WINS_CHAMPION");
  });
});

// ============================================================================
// getGuildCompetitionById
// ============================================================================

describe("getGuildCompetitionById", () => {
  test("returns competition when it exists", async () => {
    const input: CreateCompetitionInput = {
      serverId: testGuildId("123456789012345678"),
      ownerId: testAccountId("987654321098765432"),
      channelId: testChannelId("111222333444555666"),
      title: "Test",
      description: "Test",
      visibility: "OPEN",
      maxParticipants: 50,
      dates: { type: "SEASON", seasonId: "2025_SEASON_3_ACT_1" },
      criteria: mostSoloGamesCriteria,
    };

    const created = await createCompetition(prisma, input);
    const found = await getGuildCompetitionById(
      prisma,
      created.id,
      created.serverId,
    );

    expect(found).not.toBeNull();
    expect(found?.id).toBe(created.id);
  });

  test("returns null for non-existent ID", async () => {
    const found = await getGuildCompetitionById(
      prisma,
      99_999,
      testGuildId("123456789012345678"),
    );
    expect(found).toBeUndefined();
  });
});

// ============================================================================
// getCompetitionsByServerPaginated
// ============================================================================

async function seedSeasonCompetitions(count: number) {
  for (let i = 0; i < count; i++) {
    await createCompetition(prisma, {
      serverId: testGuildId("123456789012345678"),
      ownerId: testAccountId("987654321098765432"),
      channelId: testChannelId("111222333444555666"),
      title: `Competition ${i.toString()}`,
      description: "Test",
      visibility: "OPEN",
      maxParticipants: 50,
      dates: { type: "SEASON", seasonId: "2025_SEASON_3_ACT_1" },
      criteria: mostSoloGamesCriteria,
    });
  }
}

const SERVER_ID = testGuildId("123456789012345678");
const SEASON_ID = "2026_SEASON_2_ACT_2";

describe("getCompetitionsByServerPaginated", () => {
  test("paginates with a cursor and never repeats rows", async () => {
    await seedSeasonCompetitions(3);

    const first = await getCompetitionsByServerPaginated(
      prisma,
      testGuildId("123456789012345678"),
      { limit: 2 },
    );
    expect(first.items).toHaveLength(2);
    expect(first.nextCursor).not.toBeNull();

    expect(first.nextCursor).not.toBeNull();
    const second = await getCompetitionsByServerPaginated(
      prisma,
      testGuildId("123456789012345678"),
      { limit: 2, cursor: first.nextCursor ?? 0 },
    );
    expect(second.items).toHaveLength(1);
    expect(second.nextCursor).toBeNull();

    const firstIds = first.items.map((c) => c.id);
    const secondIds = second.items.map((c) => c.id);
    expect(firstIds).not.toContain(secondIds[0]);
    expect(new Set([...firstIds, ...secondIds]).size).toBe(3);
  });

  test("filters by owner", async () => {
    const owner = testAccountId("111111111111111111");
    const mine = await createCompetitionFixture(prisma, {
      serverId: SERVER_ID,
      ownerId: owner,
    });
    await createCompetitionFixture(prisma, {
      serverId: SERVER_ID,
      ownerId: testAccountId("222222222222222222"),
    });

    const { items } = await getCompetitionsByServerPaginated(
      prisma,
      SERVER_ID,
      { ownerId: owner, limit: 10 },
    );
    expect(items.map((item) => item.id)).toEqual([mine.id]);
  });
});

const DAY_MS = 86_400_000;

async function activeIds(now: Date) {
  const { items } = await getCompetitionsByServerPaginated(prisma, SERVER_ID, {
    activeOnly: true,
    limit: 10,
    now,
  });
  return items.map((item) => item.id);
}

async function createSeasonCompetition() {
  return await createCompetition(prisma, {
    serverId: SERVER_ID,
    ownerId: testAccountId("987654321098765432"),
    channelId: testChannelId("111222333444555666"),
    title: "Season",
    description: "Test",
    visibility: "OPEN",
    maxParticipants: 50,
    dates: { type: "SEASON", seasonId: SEASON_ID },
    criteria: mostSoloGamesCriteria,
  });
}

describe("getCompetitionsByServerPaginated activeOnly", () => {
  test("keeps a fixed-date competition only until it ends or is cancelled", async () => {
    const now = new Date();
    const running = await createCompetitionFixture(prisma, {
      serverId: SERVER_ID,
      startDate: now,
      endDate: new Date(now.getTime() + 7 * DAY_MS),
    });
    await createCompetitionFixture(prisma, {
      serverId: SERVER_ID,
      startDate: new Date(now.getTime() - 14 * DAY_MS),
      endDate: new Date(now.getTime() - 7 * DAY_MS),
    });
    expect(await activeIds(now)).toEqual([running.id]);

    await cancelCompetition(prisma, running.id);
    expect(await activeIds(now)).toEqual([]);
  });

  test("keeps a season competition only while its season runs", async () => {
    const { activeAt, inactiveAt } = await getSeasonFilterTimes(
      prisma,
      SEASON_ID,
    );
    const competition = await createSeasonCompetition();

    expect(await activeIds(activeAt)).toEqual([competition.id]);
    expect(await activeIds(inactiveAt)).toEqual([]);
  });

  test("leaves out a competition already processed as ended, even while its season runs", async () => {
    const { activeAt } = await getSeasonFilterTimes(prisma, SEASON_ID);
    const competition = await createSeasonCompetition();
    await prisma.competition.update({
      where: { id: competition.id },
      data: { endProcessedAt: new Date() },
    });

    expect(await activeIds(activeAt)).toEqual([]);
  });
});

// ============================================================================
// cancelCompetition
// ============================================================================

describe("cancelCompetition", () => {
  test("sets isCancelled flag to true", async () => {
    const created = await createCompetition(prisma, {
      serverId: testGuildId("123456789012345678"),
      ownerId: testAccountId("987654321098765432"),
      channelId: testChannelId("111222333444555666"),
      title: "Test",
      description: "Test",
      visibility: "OPEN",
      maxParticipants: 50,
      dates: { type: "SEASON", seasonId: "2025_SEASON_3_ACT_1" },
      criteria: mostSoloGamesCriteria,
    });

    const cancelled = await cancelCompetition(prisma, created.id);
    expect(cancelled.isCancelled).toBe(true);
  });

  test("throws for non-existent competition", async () => {
    let error: unknown = null;
    try {
      await cancelCompetition(prisma, 99_999);
    } catch (error_) {
      error = error_;
    }
    expect(error).not.toBeNull();
  });
});
