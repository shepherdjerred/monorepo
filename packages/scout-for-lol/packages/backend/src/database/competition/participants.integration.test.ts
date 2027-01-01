import { afterAll, beforeEach, describe, expect, test } from "vitest";
import {
  acceptInvitation,
  addParticipant,
  getParticipants,
  removeParticipant,
} from "#src/database/competition/participants.ts";
import { ErrorSchema } from "#src/utils/errors.ts";
import type { DiscordAccountId } from "@scout-for-lol/data";
import { testGuildId, testAccountId } from "#src/testing/test-ids.ts";
import { createTestDatabase } from "#src/testing/test-database.ts";
import {
  createCompetitionFixture,
  createCompetitionPlayerFixture,
  resetCompetitionFixtures,
} from "#src/testing/competition-fixtures.ts";

// Create a test database
const { prisma } = createTestDatabase("participants-test");
const FIXTURE_GUILD_ID = testGuildId("123456789012345678");

// Test helpers
async function createTestCompetition(maxParticipants = 50) {
  const competition = await createCompetitionFixture(prisma, {
    maxParticipants,
  });
  return { competitionId: competition.id };
}

async function createTestPlayer(alias: string, discordId: DiscordAccountId) {
  const player = await createCompetitionPlayerFixture(prisma, {
    alias,
    discordId,
  });
  return { playerId: player.id };
}

async function fillCompetition(
  competitionId: Parameters<typeof addParticipant>[0]["competitionId"],
  count: number,
) {
  const discordIds = [
    testAccountId("111111111111111111"),
    testAccountId("111111111111111112"),
    testAccountId("111111111111111113"),
  ];
  for (const [index, discordId] of discordIds.slice(0, count).entries()) {
    const { playerId } = await createTestPlayer(
      `Player${index.toString()}`,
      discordId,
    );
    await addParticipant({
      prisma,
      guildId: FIXTURE_GUILD_ID,
      competitionId,
      playerId,
      status: "JOINED",
    });
  }
}

async function createMixedParticipants(leaveThird = false) {
  const { competitionId } = await createTestCompetition();
  const { playerId: joinedPlayerId } = await createTestPlayer(
    "Player1",
    testAccountId("111111111111111111"),
  );
  const { playerId: invitedPlayerId } = await createTestPlayer(
    "Player2",
    testAccountId("222222222222222222"),
  );
  const { playerId: thirdPlayerId } = await createTestPlayer(
    "Player3",
    testAccountId("333333333333333333"),
  );
  await addParticipant({
    prisma,
    guildId: FIXTURE_GUILD_ID,
    competitionId,
    playerId: joinedPlayerId,
    status: "JOINED",
  });
  await addParticipant({
    prisma,
    guildId: FIXTURE_GUILD_ID,
    competitionId,
    playerId: invitedPlayerId,
    status: "INVITED",
    invitedBy: testAccountId("444444444444444444"),
  });
  await addParticipant({
    prisma,
    guildId: FIXTURE_GUILD_ID,
    competitionId,
    playerId: thirdPlayerId,
    status: "JOINED",
  });
  if (leaveThird) {
    await removeParticipant(prisma, competitionId, thirdPlayerId);
  }
  return competitionId;
}

beforeEach(async () => {
  await resetCompetitionFixtures(prisma);
});
afterAll(async () => {
  await prisma.$disconnect();
});

// ============================================================================
// addParticipant - JOINED status
// ============================================================================

describe("addParticipant - JOINED status", () => {
  test("adds participant with JOINED status successfully", async () => {
    const { competitionId } = await createTestCompetition();
    const { playerId } = await createTestPlayer(
      "TestPlayer",
      testAccountId("111111111111111111"),
    );

    const participant = await addParticipant({
      prisma,
      guildId: FIXTURE_GUILD_ID,
      competitionId: competitionId,
      playerId: playerId,
      status: "JOINED",
    });

    expect(participant.competitionId).toBe(competitionId);
    expect(participant.playerId).toBe(playerId);
    expect(participant.status).toBe("JOINED");
    expect(participant.joinedAt).toBeInstanceOf(Date);
    expect(participant.invitedAt).toBeNull();
    expect(participant.invitedBy).toBeNull();
    expect(participant.leftAt).toBeNull();
  });

  test("sets joinedAt timestamp", async () => {
    const { competitionId } = await createTestCompetition();
    const { playerId } = await createTestPlayer(
      "TestPlayer",
      testAccountId("111111111111111111"),
    );

    const before = new Date();
    const participant = await addParticipant({
      prisma,
      guildId: FIXTURE_GUILD_ID,
      competitionId: competitionId,
      playerId: playerId,
      status: "JOINED",
    });
    const after = new Date();

    expect(participant.joinedAt).not.toBeNull();
    if (participant.joinedAt) {
      expect(participant.joinedAt.getTime()).toBeGreaterThanOrEqual(
        before.getTime(),
      );
      expect(participant.joinedAt.getTime()).toBeLessThanOrEqual(
        after.getTime(),
      );
    }
  });
});

// ============================================================================
// addParticipant - INVITED status
// ============================================================================

describe("addParticipant - INVITED status", () => {
  test("adds participant with INVITED status successfully", async () => {
    const { competitionId } = await createTestCompetition();
    const { playerId } = await createTestPlayer(
      "TestPlayer",
      testAccountId("111111111111111111"),
    );
    const inviterId = testAccountId("222222222222222222");

    const participant = await addParticipant({
      prisma,
      guildId: FIXTURE_GUILD_ID,
      competitionId: competitionId,
      playerId: playerId,
      status: "INVITED",
      invitedBy: inviterId,
    });

    expect(participant.status).toBe("INVITED");
    expect(participant.invitedAt).toBeInstanceOf(Date);
    expect(participant.invitedBy).toBe(inviterId);
    expect(participant.joinedAt).toBeNull();
    expect(participant.leftAt).toBeNull();
  });

  test("can transition from INVITED to JOINED", async () => {
    const { competitionId } = await createTestCompetition();
    const { playerId } = await createTestPlayer(
      "TestPlayer",
      testAccountId("111111111111111111"),
    );

    await addParticipant({
      prisma,
      guildId: FIXTURE_GUILD_ID,
      competitionId,
      playerId,
      status: "INVITED",
      invitedBy: testAccountId("222222222222222222"),
    });

    const updated = await acceptInvitation(prisma, competitionId, playerId);

    expect(updated.status).toBe("JOINED");
    expect(updated.joinedAt).toBeInstanceOf(Date);
    expect(updated.invitedAt).toBeInstanceOf(Date); // Preserved
    expect(updated.invitedBy).toBe(testAccountId("222222222222222222")); // Preserved
  });
});

// ============================================================================
// addParticipant - duplicate prevention
// ============================================================================

async function expectThrowsContaining(
  action: () => Promise<unknown>,
  expected: string,
): Promise<void> {
  let error: unknown = null;
  try {
    await action();
  } catch (error_) {
    error = error_;
  }
  expect(error).not.toBeNull();
  const errorResult = ErrorSchema.safeParse(error);
  if (errorResult.success) {
    expect(errorResult.data.message).toContain(expected);
  }
}

async function createJoinedThenLeftParticipant() {
  const { competitionId } = await createTestCompetition();
  const { playerId } = await createTestPlayer(
    "TestPlayer",
    testAccountId("111111111111111111"),
  );
  await addParticipant({
    prisma,
    guildId: FIXTURE_GUILD_ID,
    competitionId,
    playerId,
    status: "JOINED",
  });
  await removeParticipant(prisma, competitionId, playerId);
  return { competitionId, playerId };
}

describe("addParticipant - duplicate prevention", () => {
  test("throws error when adding same participant twice", async () => {
    const { competitionId } = await createTestCompetition();
    const { playerId } = await createTestPlayer(
      "TestPlayer",
      testAccountId("111111111111111111"),
    );

    await addParticipant({
      prisma,
      guildId: FIXTURE_GUILD_ID,
      competitionId: competitionId,
      playerId: playerId,
      status: "JOINED",
    });

    await expectThrowsContaining(
      () =>
        addParticipant({
          prisma,
          guildId: FIXTURE_GUILD_ID,
          competitionId,
          playerId,
          status: "JOINED",
        }),
      "already a participant",
    );
  });

  test("throws error when player has already left", async () => {
    const { competitionId, playerId } = await createJoinedThenLeftParticipant();

    await expectThrowsContaining(
      () =>
        addParticipant({
          prisma,
          guildId: FIXTURE_GUILD_ID,
          competitionId,
          playerId,
          status: "JOINED",
        }),
      "Cannot rejoin",
    );
  });
});

// ============================================================================
// addParticipant - max participants
// ============================================================================

describe("addParticipant - max participants", () => {
  test("allows adding up to maxParticipants", async () => {
    const { competitionId } = await createTestCompetition(3);
    await fillCompetition(competitionId, 3);

    const participants = await getParticipants(prisma, competitionId);
    expect(participants).toHaveLength(3);
  });

  test("throws error when exceeding maxParticipants", async () => {
    const { competitionId } = await createTestCompetition(3);
    await fillCompetition(competitionId, 3);

    const { playerId } = await createTestPlayer(
      "Player4",
      testAccountId("444444444444444444"),
    );

    await expectThrowsContaining(
      () =>
        addParticipant({
          prisma,
          guildId: FIXTURE_GUILD_ID,
          competitionId,
          playerId,
          status: "JOINED",
        }),
      "maximum participants",
    );
  });

  test("LEFT participants don't count towards limit", async () => {
    const { competitionId } = await createTestCompetition(2);

    // Add 2 participants
    const { playerId: p1 } = await createTestPlayer(
      "Player1",
      testAccountId("111111111111111111"),
    );
    const { playerId: p2 } = await createTestPlayer(
      "Player2",
      testAccountId("222222222222222222"),
    );
    await addParticipant({
      prisma,
      guildId: FIXTURE_GUILD_ID,
      competitionId: competitionId,
      playerId: p1,
      status: "JOINED",
    });
    await addParticipant({
      prisma,
      guildId: FIXTURE_GUILD_ID,
      competitionId: competitionId,
      playerId: p2,
      status: "JOINED",
    });

    // One leaves
    await removeParticipant(prisma, competitionId, p1);

    // Should be able to add a new participant
    const { playerId: p3 } = await createTestPlayer(
      "Player3",
      testAccountId("333333333333333333"),
    );
    const participant = await addParticipant({
      prisma,
      guildId: FIXTURE_GUILD_ID,
      competitionId: competitionId,
      playerId: p3,
      status: "JOINED",
    });

    expect(participant.status).toBe("JOINED");
  });
});

// ============================================================================
// removeParticipant
// ============================================================================

describe("removeParticipant", () => {
  test("changes status to LEFT and sets leftAt", async () => {
    const { competitionId } = await createTestCompetition();
    const { playerId } = await createTestPlayer(
      "TestPlayer",
      testAccountId("111111111111111111"),
    );

    await addParticipant({
      prisma,
      guildId: FIXTURE_GUILD_ID,
      competitionId: competitionId,
      playerId: playerId,
      status: "JOINED",
    });

    const before = new Date();
    const updated = await removeParticipant(prisma, competitionId, playerId);
    const after = new Date();

    expect(updated.status).toBe("LEFT");
    expect(updated.leftAt).toBeInstanceOf(Date);
    if (updated.leftAt) {
      expect(updated.leftAt.getTime()).toBeGreaterThanOrEqual(before.getTime());
      expect(updated.leftAt.getTime()).toBeLessThanOrEqual(after.getTime());
    }
  });

  test("preserves joinedAt timestamp", async () => {
    const { competitionId } = await createTestCompetition();
    const { playerId } = await createTestPlayer(
      "TestPlayer",
      testAccountId("111111111111111111"),
    );

    const added = await addParticipant({
      prisma,
      guildId: FIXTURE_GUILD_ID,
      competitionId: competitionId,
      playerId: playerId,
      status: "JOINED",
    });
    const originalJoinedAt = added.joinedAt;

    const removed = await removeParticipant(prisma, competitionId, playerId);

    expect(removed.joinedAt).toEqual(originalJoinedAt);
  });

  test("throws error for non-existent participant", async () => {
    const { competitionId } = await createTestCompetition();
    const { playerId } = await createTestPlayer(
      "TestPlayer",
      testAccountId("111111111111111111"),
    );

    await expectThrowsContaining(
      () => removeParticipant(prisma, competitionId, playerId),
      "not found",
    );
  });

  test("throws error when already left", async () => {
    const { competitionId, playerId } = await createJoinedThenLeftParticipant();

    await expectThrowsContaining(
      () => removeParticipant(prisma, competitionId, playerId),
      "already left",
    );
  });
});

// ============================================================================
// getParticipants - filtering
// ============================================================================

describe("getParticipants - filtering", () => {
  test("returns all participants by default", async () => {
    const competitionId = await createMixedParticipants(true);

    const all = await getParticipants(prisma, competitionId);

    expect(all).toHaveLength(3);
  });

  test("filters by status=JOINED", async () => {
    const competitionId = await createMixedParticipants();

    const joined = await getParticipants(prisma, competitionId, "JOINED");

    expect(joined).toHaveLength(2);
    expect(joined.every((p) => p.status === "JOINED")).toBe(true);
  });

  test("filters by status=INVITED", async () => {
    const competitionId = await createMixedParticipants();

    const invited = await getParticipants(prisma, competitionId, "INVITED");

    expect(invited).toHaveLength(1);
    expect(invited[0]?.status).toBe("INVITED");
  });

  test("returns empty array for empty competition", async () => {
    const { competitionId } = await createTestCompetition();

    const participants = await getParticipants(prisma, competitionId);

    expect(participants).toHaveLength(0);
  });
});

// ============================================================================
// Participant with Player relation
// ============================================================================

describe("Participant with Player relation", () => {
  test("can include Player data when querying participants", async () => {
    const { competitionId } = await createTestCompetition();
    const { playerId } = await createTestPlayer(
      "TestPlayer",
      testAccountId("111111111111111111"),
    );

    await addParticipant({
      prisma,
      guildId: FIXTURE_GUILD_ID,
      competitionId: competitionId,
      playerId: playerId,
      status: "JOINED",
    });

    const participants = await getParticipants(
      prisma,
      competitionId,
      undefined,
      true,
    );

    expect(participants).toHaveLength(1);
    const participant = participants[0];
    if (!participant) {
      throw new Error("Participant not found");
    }

    // Query again with proper typing to get player data
    const withPlayer = await prisma.competitionParticipant.findUnique({
      where: {
        competitionId_playerId: {
          competitionId,
          playerId,
        },
      },
      include: {
        player: true,
      },
    });

    expect(withPlayer).not.toBeNull();
    expect(withPlayer?.player.alias).toBe("TestPlayer");
    expect(withPlayer?.player.discordId).toBe(
      testAccountId("111111111111111111"),
    );
  });
});
