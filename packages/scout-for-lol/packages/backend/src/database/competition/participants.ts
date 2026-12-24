import {
  type CompetitionId,
  type DiscordAccountId,
  type DiscordGuildId,
  type ParticipantStatus,
  ParticipantStatusSchema,
  type PlayerId,
  PlayerIdSchema,
} from "@scout-for-lol/data";
import type { CompetitionParticipant } from "#generated/prisma/client/index.js";
import type { Db, ExtendedPrismaClient } from "#src/database/index.ts";
import type {
  UnscopedDb,
  UnscopedPrismaClient,
} from "#src/database/tenancy/unscoped.ts";
import { isCompetitionActive } from "#src/database/competition/validation.ts";
import { match } from "ts-pattern";

// ============================================================================
// Shared lookups
// ============================================================================

/**
 * The composite unique key used to address a single participant row. Branded
 * `CompetitionId`/`PlayerId` values widen to `number` on the way in.
 */
function participantKey(
  competitionId: number,
  playerId: number,
): { competitionId_playerId: { competitionId: number; playerId: number } } {
  return { competitionId_playerId: { competitionId, playerId } };
}

/**
 * Look up a single participant row by (competitionId, playerId), or `null` if
 * none exists. Callers apply their own not-found / status handling.
 */
function findParticipant(
  prisma: Db,
  competitionId: number,
  playerId: number,
): Promise<CompetitionParticipant | null> {
  return prisma.competitionParticipant.findUnique({
    where: participantKey(competitionId, playerId),
  });
}

// ============================================================================
// Add Participant
// ============================================================================

/**
 * Add a participant to a competition with JOINED or INVITED status
 *
 * @param options - Function options
 * @param options.prisma - Prisma client instance
 * @param options.competitionId - Competition ID
 * @param options.playerId - Player ID
 * @param options.status - JOINED or INVITED
 * @param options.invitedBy - Discord user ID of inviter (required for INVITED status)
 * @returns Created participant record
 * @throws If competition not found, participant limit reached, or duplicate participant
 */
export async function addParticipant(
  options: (
    | { prisma: Db; guildId: DiscordGuildId }
    | { prisma: UnscopedDb; guildId?: undefined }
  ) & {
    competitionId: CompetitionId;
    playerId: PlayerId;
    status: ParticipantStatus;
    invitedBy?: DiscordAccountId;
  },
): Promise<CompetitionParticipant> {
  const { prisma, competitionId, playerId, status, invitedBy = null } = options;
  const now = new Date();

  // Get competition to check limits and status
  // Use getGuildCompetitionById / getCompetitionById to ensure dates are populated from seasonId
  const { getCompetitionById, getGuildCompetitionById } =
    await import("./queries.js");
  const competition =
    options.guildId === undefined
      ? await getCompetitionById(options.prisma, competitionId)
      : await getGuildCompetitionById(
          options.prisma,
          competitionId,
          options.guildId,
        );

  if (!competition) {
    throw new Error(`Competition ${competitionId.toString()} not found`);
  }

  // Check if competition is active (not cancelled, not ended)
  // Season-based competitions now have endDate populated from the season
  const active = isCompetitionActive(
    competition.isCancelled,
    competition.endDate,
    now,
  );

  if (!active) {
    throw new Error("Cannot join an inactive competition");
  }

  // Count current active participants (not LEFT)
  const activeParticipantCount = await prisma.competitionParticipant.count({
    where: {
      competitionId,
      status: { not: "LEFT" },
    },
  });

  if (activeParticipantCount >= competition.maxParticipants) {
    throw new Error(
      `Competition has reached maximum participants (${competition.maxParticipants.toString()})`,
    );
  }

  // Check if participant already exists
  const existing = await findParticipant(prisma, competitionId, playerId);

  if (existing) {
    // If they previously left, they cannot rejoin
    if (existing.status === "LEFT") {
      throw new Error("Cannot rejoin a competition after leaving");
    }

    // If they're already joined or invited, this is a duplicate
    throw new Error(
      `Player ${playerId.toString()} is already a participant with status ${existing.status}`,
    );
  }

  // Create the participant
  return await prisma.competitionParticipant.create({
    data: {
      competitionId,
      playerId,
      status,
      invitedBy: status === "INVITED" ? invitedBy : null,
      invitedAt: status === "INVITED" ? now : null,
      joinedAt: status === "JOINED" ? now : null,
      leftAt: null,
    },
  });
}

/**
 * Enroll every tracked player in a guild into a competition as JOINED, up to
 * the competition's participant cap. Backs SERVER_WIDE competitions (opt-out
 * visibility) and the manual "add all members" action.
 *
 * Eligibility is checked up front — an inactive (ended/cancelled) competition,
 * players who are already participants, players who previously LEFT, and the
 * participant cap are all handled here — so `addParticipant` is only called for
 * players that can actually be enrolled. Consequently there is no per-player
 * catch: any error `addParticipant` throws is an unexpected (infrastructure or
 * programming) failure and is left to propagate so it fails the enclosing
 * mutation rather than silently reporting a partial roster as success.
 *
 * An inactive competition (e.g. a SERVER_WIDE created with an already-past date
 * range) enrolls nobody instead of throwing, so a create-then-enroll caller is
 * never left retrying against an orphaned row. Candidates are scanned
 * oldest-first and ineligible ones are skipped without consuming a slot, so a
 * `LEFT` row among the oldest players never blocks a later eligible player from
 * filling the cap.
 */
export async function bulkEnrollTrackedPlayers(options: {
  prisma: Db;
  competitionId: CompetitionId;
  guildId: DiscordGuildId;
}): Promise<{ added: number }> {
  const { prisma, competitionId, guildId } = options;

  const { getGuildCompetitionById } = await import("./queries.js");
  const competition = await getGuildCompetitionById(
    prisma,
    competitionId,
    guildId,
  );
  if (!competition) {
    throw new Error(`Competition ${competitionId.toString()} not found`);
  }
  if (
    !isCompetitionActive(
      competition.isCancelled,
      competition.endDate,
      new Date(),
    )
  ) {
    return { added: 0 };
  }

  const existing = await prisma.competitionParticipant.findMany({
    where: { competitionId },
    select: { playerId: true, status: true },
  });
  const knownPlayerIds = new Set(existing.map((row) => row.playerId));

  // Pending invitations become full members — SERVER_WIDE is opt-out, so an
  // outstanding invite is treated as acceptance (otherwise the row keeps
  // joinedAt = null and the leaderboard excludes it). LEFT is the explicit
  // opt-out and stays untouched. Promoting INVITED does not change the active
  // count (INVITED already counts as non-LEFT), so it never affects the cap.
  for (const row of existing) {
    if (row.status === "INVITED") {
      await acceptInvitation(prisma, competitionId, row.playerId);
    }
  }
  let activeCount = existing.filter((row) => row.status !== "LEFT").length;

  // Scan all tracked players oldest-first, enrolling those not yet on the
  // roster until the cap is filled. Already-known rows (JOINED / INVITED /
  // LEFT, all handled above) are skipped without consuming a slot, so the cap
  // is filled with eligible players rather than cut short by ineligible ones.
  const players = await prisma.player.findMany({
    where: { serverId: guildId },
    select: { id: true },
    orderBy: { id: "asc" },
  });

  let added = 0;
  for (const player of players) {
    if (activeCount >= competition.maxParticipants) {
      break;
    }
    if (knownPlayerIds.has(player.id)) {
      continue;
    }
    await addParticipant({
      prisma,
      guildId,
      competitionId,
      playerId: PlayerIdSchema.parse(player.id),
      status: "JOINED",
    });
    activeCount += 1;
    added += 1;
  }
  return { added };
}

/**
 * Validate and join the exact tracked-player selection supplied at creation.
 * The caller owns the surrounding transaction, so a rejected roster also
 * rolls back the competition row.
 */
export async function enrollInitialPlayers(options: {
  prisma: Db;
  competitionId: CompetitionId;
  guildId: DiscordGuildId;
  playerIds: PlayerId[];
  maxParticipants: number;
}): Promise<{ added: number }> {
  const { prisma, competitionId, guildId, playerIds, maxParticipants } =
    options;
  if (new Set(playerIds).size !== playerIds.length) {
    throw new InitialEntrantsValidationError(
      "Initial entrants must be unique.",
    );
  }
  if (playerIds.length > maxParticipants) {
    throw new InitialEntrantsValidationError(
      `Initial entrants exceed the participant cap (${maxParticipants.toString()}).`,
    );
  }
  if (playerIds.length === 0) {
    return { added: 0 };
  }

  const players = await prisma.player.findMany({
    where: { id: { in: playerIds }, serverId: guildId },
    select: { id: true, serverId: true },
  });
  if (
    players.length !== playerIds.length ||
    players.some((player) => player.serverId !== guildId)
  ) {
    throw new InitialEntrantsValidationError(
      "Every initial entrant must be a tracked player in this server.",
    );
  }

  const now = new Date();
  const result = await prisma.competitionParticipant.createMany({
    data: playerIds.map((playerId) => ({
      competitionId,
      playerId,
      status: "JOINED",
      invitedBy: null,
      invitedAt: null,
      joinedAt: now,
      leftAt: null,
    })),
  });
  return { added: result.count };
}

export class InitialEntrantsValidationError extends Error {}

// ============================================================================
// Update Participant Status
// ============================================================================

/**
 * Transition a participant from INVITED to JOINED
 *
 * @param prisma - Prisma client instance
 * @param competitionId - Competition ID
 * @param playerId - Player ID
 * @returns Updated participant record
 * @throws If participant not found or not in INVITED status
 */
export async function acceptInvitation(
  prisma: Db,
  competitionId: number,
  playerId: number,
): Promise<CompetitionParticipant> {
  const participant = await findParticipant(prisma, competitionId, playerId);

  if (!participant) {
    throw new Error("Participant not found");
  }

  if (participant.status !== "INVITED") {
    throw new Error(
      `Cannot accept invitation - current status is ${participant.status}`,
    );
  }

  return await prisma.competitionParticipant.update({
    where: participantKey(competitionId, playerId),
    data: {
      status: "JOINED",
      joinedAt: new Date(),
    },
  });
}

// ============================================================================
// Remove Participant
// ============================================================================

/**
 * Remove a participant from a competition (soft delete - sets status to LEFT)
 *
 * @param prisma - Prisma client instance
 * @param competitionId - Competition ID
 * @param playerId - Player ID
 * @returns Updated participant record with LEFT status
 * @throws If participant not found or already left
 */
export async function removeParticipant(
  prisma: ExtendedPrismaClient,
  competitionId: number,
  playerId: number,
): Promise<CompetitionParticipant> {
  const participant = await findParticipant(prisma, competitionId, playerId);

  if (!participant) {
    throw new Error(
      `Participant not found: competitionId=${competitionId.toString()}, playerId=${playerId.toString()}`,
    );
  }

  if (participant.status === "LEFT") {
    throw new Error("Participant has already left the competition");
  }

  return await prisma.competitionParticipant.update({
    where: participantKey(competitionId, playerId),
    data: {
      status: "LEFT",
      leftAt: new Date(),
    },
  });
}

// ============================================================================
// Query Participants
// ============================================================================

/**
 * Get all participants for a competition, optionally filtered by status
 *
 * @param prisma - Prisma client instance
 * @param competitionId - Competition ID
 * @param statusFilter - Optional status filter (JOINED, INVITED, or LEFT)
 * @param includePlayer - Whether to include Player relation data
 * @returns Array of participants
 */
export async function getParticipants(
  prisma: ExtendedPrismaClient,
  competitionId: CompetitionId,
  statusFilter?: ParticipantStatus,
  includePlayer = false,
): Promise<CompetitionParticipant[]> {
  return await prisma.competitionParticipant.findMany({
    where: {
      competitionId,
      ...(statusFilter ? { status: statusFilter } : {}),
    },
    ...(includePlayer ? { include: { player: true } } : {}),
    orderBy: {
      joinedAt: "asc",
    },
  });
}

/**
 * Get participant status for a specific player in a competition
 *
 * @param prisma - Prisma client instance
 * @param competitionId - Competition ID
 * @param playerId - Player ID
 * @returns Participant status or null if not a participant
 */
export async function getParticipantStatus(
  prisma: ExtendedPrismaClient,
  competitionId: number,
  playerId: number,
): Promise<ParticipantStatus | null> {
  const participant = await prisma.competitionParticipant.findUnique({
    where: participantKey(competitionId, playerId),
    select: {
      status: true,
    },
  });

  if (!participant) {
    return null;
  }

  // Validate status with Zod schema
  const statusResult = ParticipantStatusSchema.safeParse(participant.status);
  if (!statusResult.success) {
    throw new Error(
      `Invalid participant status in database: ${participant.status}`,
    );
  }

  return statusResult.data;
}

// ============================================================================
// Validation
// ============================================================================

/**
 * Check if a player can join a competition
 *
 * Validates:
 * - Competition exists and is active
 * - Under participant limit
 * - Player is not already a participant (or hasn't left)
 *
 * @param prisma - Prisma client instance
 * @param competitionId - Competition ID
 * @param playerId - Player ID
 * @returns Object with canJoin boolean and optional reason string
 */
export async function canJoinCompetition(
  prisma: UnscopedPrismaClient,
  competitionId: CompetitionId,
  playerId: PlayerId,
): Promise<{ canJoin: boolean; reason?: string }> {
  // Check if competition exists
  // Use getCompetitionById to ensure dates are populated from seasonId
  const { getCompetitionById } = await import("./queries.js");
  const competition = await getCompetitionById(prisma, competitionId);

  if (!competition) {
    return { canJoin: false, reason: "Competition not found" };
  }

  // Check if competition is active
  // Season-based competitions now have endDate populated from the season
  const now = new Date();
  const active = isCompetitionActive(
    competition.isCancelled,
    competition.endDate,
    now,
  );

  if (!active) {
    return competition.isCancelled
      ? { canJoin: false, reason: "Competition is cancelled" }
      : { canJoin: false, reason: "Competition has ended" };
  }

  // Check if player is already a participant
  const existingParticipant = await findParticipant(
    prisma,
    competitionId,
    playerId,
  );

  if (existingParticipant) {
    return match(existingParticipant.status)
      .with("JOINED", () => ({ canJoin: false, reason: "Already joined" }))
      .with("INVITED", () => ({
        canJoin: false,
        reason: "Already invited (use accept instead)",
      }))
      .with("LEFT", () => ({
        canJoin: false,
        reason: "Cannot rejoin after leaving",
      }))
      .exhaustive();
  }

  // Check participant limit
  const activeParticipantCount = await prisma.competitionParticipant.count({
    where: {
      competitionId,
      status: { not: "LEFT" },
    },
  });

  if (activeParticipantCount >= competition.maxParticipants) {
    return {
      canJoin: false,
      reason: `Competition has reached maximum participants (${competition.maxParticipants.toString()})`,
    };
  }

  return { canJoin: true };
}
