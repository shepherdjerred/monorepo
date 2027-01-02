import { afterAll, beforeEach, describe, expect, test } from "vitest";
import { addParticipant } from "#src/database/competition/participants.ts";
import {
  validateOwnerLimit,
  validateServerLimit,
} from "#src/database/competition/validation.ts";
import { clearAllRateLimits } from "#src/database/competition/rate-limit.ts";
import type {
  CompetitionId,
  DiscordAccountId,
  DiscordGuildId,
  PlayerId,
} from "@scout-for-lol/data";

import { testGuildId, testAccountId } from "#src/testing/test-ids.ts";
import { createTestDatabase } from "#src/testing/test-database.ts";
import {
  createCompetitionFixture,
  createCompetitionPlayerFixture,
  resetCompetitionFixtures,
} from "#src/testing/competition-fixtures.ts";

// ============================================================================
// Test Database Setup
// ============================================================================

const { prisma } = createTestDatabase("competition-business-logic-test");
const FIXTURE_GUILD_ID = testGuildId("123456789012345678");

beforeEach(async () => {
  await resetCompetitionFixtures(prisma);
  clearAllRateLimits();
});
afterAll(async () => {
  await prisma.$disconnect();
});

// ============================================================================
// Test Helpers
// ============================================================================

async function createTestPlayer(
  serverId: DiscordGuildId,
  discordId: DiscordAccountId,
  alias: string,
): Promise<{ playerId: PlayerId }> {
  const player = await createCompetitionPlayerFixture(prisma, {
    alias,
    discordId,
    serverId,
    creatorDiscordId: discordId,
  });
  return { playerId: player.id };
}

async function createTestCompetition(
  serverId: DiscordGuildId,
  ownerId: DiscordAccountId,
  options?: {
    visibility?: "OPEN" | "INVITE_ONLY" | "SERVER_WIDE";
    maxParticipants?: number;
    isCancelled?: boolean;
    startDate?: Date;
    endDate?: Date;
  },
): Promise<{ competitionId: CompetitionId }> {
  const now = new Date();
  const tomorrow = new Date(now);
  tomorrow.setDate(tomorrow.getDate() + 1);
  const nextWeek = new Date(now);
  nextWeek.setDate(nextWeek.getDate() + 7);

  const competition = await createCompetitionFixture(prisma, {
    serverId,
    ownerId,
    title: "Test Competition",
    description: "A test competition",
    ...(options?.visibility === undefined
      ? {}
      : { visibility: options.visibility }),
    ...(options?.maxParticipants === undefined
      ? {}
      : { maxParticipants: options.maxParticipants }),
    startDate: options?.startDate ?? tomorrow,
    endDate: options?.endDate ?? nextWeek,
    ...(options?.isCancelled === undefined
      ? {}
      : { cancelled: options.isCancelled }),
  });

  return { competitionId: competition.id };
}

async function createCompetitionAtLimit(
  status: "JOINED" | "INVITED" = "JOINED",
) {
  const serverId = testGuildId("123456789012345678");
  const ownerId = testAccountId("12300000123");
  const { competitionId } = await createTestCompetition(serverId, ownerId, {
    maxParticipants: 2,
    ...(status === "INVITED" ? { visibility: "INVITE_ONLY" as const } : {}),
  });
  const { playerId: player1Id } = await createTestPlayer(
    serverId,
    testAccountId("100000000010"),
    "Player1",
  );
  const { playerId: player2Id } = await createTestPlayer(
    serverId,
    testAccountId("200000000020"),
    "Player2",
  );
  await addParticipant({
    prisma,
    guildId: FIXTURE_GUILD_ID,
    competitionId,
    playerId: player1Id,
    status,
    ...(status === "INVITED" ? { invitedBy: ownerId } : {}),
  });
  await addParticipant({
    prisma,
    guildId: FIXTURE_GUILD_ID,
    competitionId,
    playerId: player2Id,
    status,
    ...(status === "INVITED" ? { invitedBy: ownerId } : {}),
  });
  return { serverId, ownerId, competitionId, player1Id };
}

async function createJoinedParticipantScenario() {
  const serverId = testGuildId("123456789012345678");
  const ownerId = testAccountId("12300000123");
  const { competitionId } = await createTestCompetition(serverId, ownerId);
  const { playerId } = await createTestPlayer(
    serverId,
    testAccountId("456000004560"),
    "TestPlayer",
  );
  await addParticipant({
    prisma,
    guildId: FIXTURE_GUILD_ID,
    competitionId,
    playerId,
    status: "JOINED",
  });
  return { competitionId, playerId };
}

async function participantStatus(
  competitionId: CompetitionId,
  playerId: PlayerId,
) {
  const participant = await prisma.competitionParticipant.findUniqueOrThrow({
    where: { competitionId_playerId: { competitionId, playerId } },
  });
  return participant.status;
}

async function markParticipantLeft(
  competitionId: CompetitionId,
  playerId: PlayerId,
): Promise<void> {
  await prisma.competitionParticipant.update({
    where: { competitionId_playerId: { competitionId, playerId } },
    data: { status: "LEFT", leftAt: new Date() },
  });
}

// ============================================================================
// Participant Management Business Rules
// ============================================================================

describe("Participant Management - Cannot join inactive competition", () => {
  test("cannot join cancelled competition", async () => {
    const serverId = testGuildId("123456789012345678");
    const ownerId = testAccountId("12300000123");
    const { playerId } = await createTestPlayer(
      serverId,
      testAccountId("456000004560"),
      "TestPlayer",
    );
    const { competitionId } = await createTestCompetition(serverId, ownerId, {
      isCancelled: true,
    });

    await expect(
      addParticipant({
        prisma,
        guildId: FIXTURE_GUILD_ID,
        competitionId,
        playerId,
        status: "JOINED",
      }),
    ).rejects.toThrow("Cannot join an inactive competition");
  });

  test("cannot join ended competition", async () => {
    const serverId = testGuildId("123456789012345678");
    const ownerId = testAccountId("12300000123");
    const now = new Date();
    const yesterday = new Date(now.getTime() - 86_400_000);
    const lastWeek = new Date(now.getTime() - 7 * 86_400_000);

    const { playerId } = await createTestPlayer(
      serverId,
      testAccountId("456000004560"),
      "TestPlayer",
    );
    const { competitionId } = await createTestCompetition(serverId, ownerId, {
      startDate: lastWeek,
      endDate: yesterday,
    });

    await expect(
      addParticipant({
        prisma,
        guildId: FIXTURE_GUILD_ID,
        competitionId,
        playerId,
        status: "JOINED",
      }),
    ).rejects.toThrow("Cannot join an inactive competition");
  });

  test("can join active competition", async () => {
    const serverId = testGuildId("123456789012345678");
    const ownerId = testAccountId("12300000123");
    const now = new Date();
    const yesterday = new Date(now.getTime() - 86_400_000);
    const nextWeek = new Date(now.getTime() + 7 * 86_400_000);

    const { playerId } = await createTestPlayer(
      serverId,
      testAccountId("456000004560"),
      "TestPlayer",
    );
    const { competitionId } = await createTestCompetition(serverId, ownerId, {
      startDate: yesterday,
      endDate: nextWeek,
    });

    const participant = await addParticipant({
      prisma,
      guildId: FIXTURE_GUILD_ID,
      competitionId,
      playerId,
      status: "JOINED",
    });
    expect(participant.status).toBe("JOINED");
  });
});

describe("Participant Management - Participant limit enforcement", () => {
  test("cannot join when participant limit is reached", async () => {
    const { serverId, competitionId } = await createCompetitionAtLimit();

    // Try to add 3rd participant
    const { playerId: player3Id } = await createTestPlayer(
      serverId,
      testAccountId("300000000030"),
      "Player3",
    );
    await expect(
      addParticipant({
        prisma,
        guildId: FIXTURE_GUILD_ID,
        competitionId,
        playerId: player3Id,
        status: "JOINED",
      }),
    ).rejects.toThrow("Competition has reached maximum participants (2)");
  });

  test("can join when below participant limit", async () => {
    const serverId = testGuildId("123456789012345678");
    const ownerId = testAccountId("12300000123");
    const { competitionId } = await createTestCompetition(serverId, ownerId, {
      maxParticipants: 2,
    });

    // Add 1 participant (below limit)
    const { playerId: player1Id } = await createTestPlayer(
      serverId,
      testAccountId("100000000010"),
      "Player1",
    );
    await addParticipant({
      prisma,
      guildId: FIXTURE_GUILD_ID,
      competitionId,
      playerId: player1Id,
      status: "JOINED",
    });

    // Can add 2nd participant
    const { playerId: player2Id } = await createTestPlayer(
      serverId,
      testAccountId("200000000020"),
      "Player2",
    );
    const participant = await addParticipant({
      prisma,
      guildId: FIXTURE_GUILD_ID,
      competitionId,
      playerId: player2Id,
      status: "JOINED",
    });
    expect(participant.status).toBe("JOINED");
  });

  test("LEFT participants do not count toward limit", async () => {
    const { serverId, competitionId, player1Id } =
      await createCompetitionAtLimit();

    // Player1 leaves
    await markParticipantLeft(competitionId, player1Id);

    // Now player3 can join (only 1 active participant)
    const { playerId: player3Id } = await createTestPlayer(
      serverId,
      testAccountId("300000000030"),
      "Player3",
    );
    const participant = await addParticipant({
      prisma,
      guildId: FIXTURE_GUILD_ID,
      competitionId,
      playerId: player3Id,
      status: "JOINED",
    });
    expect(participant.status).toBe("JOINED");
  });
});

describe("Participant Management - Cannot rejoin after leaving", () => {
  test("cannot rejoin competition after leaving", async () => {
    const { competitionId, playerId } = await createJoinedParticipantScenario();
    await markParticipantLeft(competitionId, playerId);

    // Try to rejoin
    await expect(
      addParticipant({
        prisma,
        guildId: FIXTURE_GUILD_ID,
        competitionId,
        playerId,
        status: "JOINED",
      }),
    ).rejects.toThrow("Cannot rejoin a competition after leaving");
  });
});

describe("Participant Management - Invitation system", () => {
  test("can add participant with INVITED status", async () => {
    const serverId = testGuildId("123456789012345678");
    const ownerId = testAccountId("12300000123");
    const inviterId = testAccountId("789000000");
    const { competitionId } = await createTestCompetition(serverId, ownerId, {
      visibility: "INVITE_ONLY",
    });
    const { playerId } = await createTestPlayer(
      serverId,
      testAccountId("456000004560"),
      "TestPlayer",
    );

    const participant = await addParticipant({
      prisma,
      guildId: FIXTURE_GUILD_ID,
      competitionId,
      playerId,
      status: "INVITED",
      invitedBy: inviterId,
    });

    expect(participant.status).toBe("INVITED");
    expect(participant.invitedBy).toBe(inviterId);
    expect(participant.invitedAt).toBeInstanceOf(Date);
    expect(participant.joinedAt).toBeNull();
  });

  test("INVITED participants count toward participant limit", async () => {
    const { serverId, ownerId, competitionId } =
      await createCompetitionAtLimit("INVITED");

    // Cannot invite 3rd participant
    const { playerId: player3Id } = await createTestPlayer(
      serverId,
      testAccountId("300000000030"),
      "Player3",
    );
    await expect(
      addParticipant({
        prisma,
        guildId: FIXTURE_GUILD_ID,
        competitionId,
        playerId: player3Id,
        status: "INVITED",
        invitedBy: ownerId,
      }),
    ).rejects.toThrow("Competition has reached maximum participants (2)");
  });

  test("cannot add duplicate participant", async () => {
    const { competitionId, playerId } = await createJoinedParticipantScenario();

    // Try to add same participant again
    await expect(
      addParticipant({
        prisma,
        guildId: FIXTURE_GUILD_ID,
        competitionId,
        playerId,
        status: "JOINED",
      }),
    ).rejects.toThrow("is already a participant");
  });
});

// ============================================================================
// Competition Limit Enforcement
// ============================================================================

describe("Competition Limits - Owner limit", () => {
  test("owner cannot create more than 1 active competition", async () => {
    const serverId = testGuildId("123456789012345678");
    const ownerId = testAccountId("12300000123");

    // Create first competition
    await createTestCompetition(serverId, ownerId);

    // Try to create second competition
    await expect(validateOwnerLimit(prisma, serverId, ownerId)).rejects.toThrow(
      "You already have 1 active competition",
    );
  });

  test("owner can create competition after previous one ends", async () => {
    const serverId = testGuildId("123456789012345678");
    const ownerId = testAccountId("12300000123");
    const now = new Date();
    const lastWeek = new Date(now.getTime() - 7 * 86_400_000);
    const yesterday = new Date(now.getTime() - 86_400_000);

    // Create ended competition
    await createTestCompetition(serverId, ownerId, {
      startDate: lastWeek,
      endDate: yesterday,
    });

    // Can create new competition (should not throw)
    await expect(
      validateOwnerLimit(prisma, serverId, ownerId),
    ).resolves.toBeUndefined();
  });

  test("owner can create competition after previous one is cancelled", async () => {
    const serverId = testGuildId("123456789012345678");
    const ownerId = testAccountId("12300000123");

    // Create cancelled competition
    await createTestCompetition(serverId, ownerId, {
      isCancelled: true,
    });

    // Can create new competition (should not throw)
    await expect(
      validateOwnerLimit(prisma, serverId, ownerId),
    ).resolves.toBeUndefined();
  });

  test("owner limit is per-server", async () => {
    const server1 = testGuildId("111111111111111111");
    const server2 = testGuildId("222222222222222222");
    const ownerId = testAccountId("12300000123");

    // Create competition on server1
    await createTestCompetition(server1, ownerId);

    // Can still create competition on server2 (should not throw)
    await expect(
      validateOwnerLimit(prisma, server2, ownerId),
    ).resolves.toBeUndefined();
  });
});

describe("Competition Limits - Server limit", () => {
  test("server cannot have more than 2 active competitions", async () => {
    const serverId = testGuildId("123456789012345678");

    // Create 2 competitions
    await createTestCompetition(serverId, testAccountId("10000000100"));
    await createTestCompetition(serverId, testAccountId("20000000000"));

    // Cannot create 3rd
    await expect(validateServerLimit(prisma, serverId)).rejects.toThrow(
      "This server already has 2 active competitions",
    );
  });

  test("server can create competition after one ends", async () => {
    const serverId = testGuildId("123456789012345678");
    const now = new Date();
    const lastWeek = new Date(now.getTime() - 7 * 86_400_000);
    const yesterday = new Date(now.getTime() - 86_400_000);

    // Create 2 competitions, one ended
    await createTestCompetition(serverId, testAccountId("10000000100"), {
      startDate: lastWeek,
      endDate: yesterday,
    });
    await createTestCompetition(serverId, testAccountId("20000000000"));

    // Can create 3rd (only 1 active, should not throw)
    await expect(
      validateServerLimit(prisma, serverId),
    ).resolves.toBeUndefined();
  });

  test("cancelled competitions do not count toward server limit", async () => {
    const serverId = testGuildId("123456789012345678");

    // Create 2 competitions, one cancelled
    await createTestCompetition(serverId, testAccountId("10000000100"), {
      isCancelled: true,
    });
    await createTestCompetition(serverId, testAccountId("20000000000"));

    // Can create 3rd (only 1 active, should not throw)
    await expect(
      validateServerLimit(prisma, serverId),
    ).resolves.toBeUndefined();
  });
});

// ============================================================================
// Integration: Full Competition Lifecycle
// ============================================================================

describe("Integration - Competition lifecycle", () => {
  test("complete competition lifecycle: create, join, leave", async () => {
    const serverId = testGuildId("123456789012345678");
    const ownerId = testAccountId("12300000123");

    // Create competition
    const { competitionId } = await createTestCompetition(serverId, ownerId, {
      maxParticipants: 10,
    });

    // Player joins
    const { playerId } = await createTestPlayer(
      serverId,
      testAccountId("456000004560"),
      "TestPlayer",
    );
    const participant = await addParticipant({
      prisma,
      guildId: FIXTURE_GUILD_ID,
      competitionId,
      playerId,
      status: "JOINED",
    });
    expect(participant.status).toBe("JOINED");

    // Verify joined status
    const status1 = await participantStatus(competitionId, playerId);
    expect(status1).toBe("JOINED");

    // Player leaves
    await prisma.competitionParticipant.update({
      where: {
        competitionId_playerId: {
          competitionId,
          playerId,
        },
      },
      data: {
        status: "LEFT",
        leftAt: new Date(),
      },
    });

    // Verify left status
    const status2 = await participantStatus(competitionId, playerId);
    expect(status2).toBe("LEFT");

    // Cannot rejoin
    await expect(
      addParticipant({
        prisma,
        guildId: FIXTURE_GUILD_ID,
        competitionId,
        playerId,
        status: "JOINED",
      }),
    ).rejects.toThrow("Cannot rejoin a competition after leaving");
  });

  test("invite-only competition workflow", async () => {
    const serverId = testGuildId("123456789012345678");
    const ownerId = testAccountId("12300000123");

    // Create invite-only competition
    const { competitionId } = await createTestCompetition(serverId, ownerId, {
      visibility: "INVITE_ONLY",
    });

    // Owner invites player
    const { playerId } = await createTestPlayer(
      serverId,
      testAccountId("456000004560"),
      "TestPlayer",
    );
    const invitation = await addParticipant({
      prisma,
      guildId: FIXTURE_GUILD_ID,
      competitionId,
      playerId,
      status: "INVITED",
      invitedBy: ownerId,
    });
    expect(invitation.status).toBe("INVITED");
    expect(invitation.invitedBy).toBe(ownerId);

    // Verify invited status
    const status = await participantStatus(competitionId, playerId);
    expect(status).toBe("INVITED");
  });
});
