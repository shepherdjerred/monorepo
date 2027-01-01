import type { Db } from "#src/database/index.ts";
import type { DiscordAccountId, DiscordGuildId } from "@scout-for-lol/data";

import { getLimit } from "#src/configuration/flags.ts";
import { activeOnlyWhere } from "#src/database/competition/queries.ts";

// ============================================================================
// Helper Functions
// ============================================================================

/**
 * Check if a competition is considered "active"
 * Active means: not cancelled AND (not ended OR not started yet)
 */
export function isCompetitionActive(
  isCancelled: boolean,
  endDate: Date | null,
  now: Date = new Date(),
): boolean {
  // Season-based competition (no endDate) is always active unless cancelled
  // Fixed-date competition is active until endDate passes
  return !isCancelled && (endDate === null || endDate > now);
}

// ============================================================================
// Zod Schemas for Validation
// ============================================================================

// ============================================================================
// Database Validation Functions
// ============================================================================

/**
 * Only the `competition` delegate is needed, so the root client and a
 * `$transaction` client both satisfy this — a limit check can run inside the
 * same transaction as the insert it guards.
 */
type CompetitionCountClient = Pick<Db, "competition">;

/**
 * Validate owner doesn't have too many active competitions
 * This is async so it can't be part of Zod schema refinement easily
 */
export async function validateOwnerLimit(
  prisma: CompetitionCountClient,
  serverId: DiscordGuildId,
  ownerId: DiscordAccountId,
): Promise<void> {
  // Get the limit for this owner/server combination
  const limit = getLimit("competitions_per_owner", {
    server: serverId,
    user: ownerId,
  });

  const now = new Date();

  // Count active competitions for this owner on this server
  const activeCompetitionCount = await prisma.competition.count({
    where: {
      serverId,
      ownerId,
      ...activeOnlyWhere(now),
    },
  });

  if (limit === "unlimited") {
    // noop
  } else if (activeCompetitionCount >= limit) {
    throw new Error(
      `You already have ${activeCompetitionCount.toString()} active competition(s). Please end or cancel your existing competition before creating a new one.`,
    );
  }
}

/**
 * Validate server doesn't have too many active competitions
 */
export async function validateServerLimit(
  prisma: CompetitionCountClient,
  serverId: DiscordGuildId,
  requesterId?: DiscordAccountId,
): Promise<void> {
  // Get the limit for this server and requester
  const attributes = requesterId
    ? { server: serverId, user: requesterId }
    : { server: serverId };
  const limit = getLimit("competitions_per_server", attributes);

  const now = new Date();

  // Count active competitions on this server
  const activeCompetitionCount = await prisma.competition.count({
    where: {
      serverId,
      ...activeOnlyWhere(now),
    },
  });

  if (limit === "unlimited") {
    // noop
  } else if (activeCompetitionCount >= limit) {
    throw new Error(
      `This server already has ${activeCompetitionCount.toString()} active competitions. Maximum allowed is ${limit.toString()}.`,
    );
  }
}
