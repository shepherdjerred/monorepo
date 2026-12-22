import {
  type CompetitionCriteria,
  type CompetitionGameVariant,
  type CompetitionVisibility,
  type CompetitionWithCriteria,
  type DiscordAccountId,
  type DiscordChannelId,
  type DiscordGuildId,
  type SeasonId,
  parseCompetition,
} from "@scout-for-lol/data";
import {
  type CompetitionScheduledUpdates,
  DEFAULT_COMPETITION_CRON,
  DEFAULT_SCHEDULE_TIMEZONE,
} from "@scout-for-lol/data/model/competitions/competition-cron.ts";
import { match } from "ts-pattern";
import type { Db, ExtendedPrismaClient } from "#src/database/index.ts";
import type {
  UnscopedDb,
  UnscopedPrismaClient,
} from "#src/database/tenancy/unscoped.ts";
import type { CompetitionDates } from "#src/database/competition/competition-dates.ts";
import { validateCompetitionConfiguration } from "#src/database/competition/configuration-validation.ts";
import { competitionWithSeasonInclude } from "#src/database/competition/include.ts";

// ============================================================================
// Internal helpers
// ============================================================================

/**
 * Where-clause fragment for "the competition is active right now".
 *
 * "Active" means: not cancelled, lifecycle cron has not yet ended it, and the
 * effective end date is still in the future. The end date is on the row for
 * fixed-date competitions and on the joined `Season` row for season-based
 * competitions.
 */
export function activeOnlyWhere(now: Date) {
  return {
    isCancelled: false,
    endProcessedAt: null,
    OR: [
      { endDate: { gt: now } },
      { season: { is: { endDate: { gt: now } } } },
    ],
  };
}

// ============================================================================
// Types
// ============================================================================

/**
 * Input for creating a competition
 * This is the simplified type used by query functions (not validation schema)
 */
export type CreateCompetitionInput = {
  serverId: DiscordGuildId;
  ownerId: DiscordAccountId;
  channelId: DiscordChannelId;
  title: string;
  description: string;
  gameVariant?: CompetitionGameVariant;
  visibility: CompetitionVisibility;
  maxParticipants: number;
  dates: CompetitionDates;
  criteria: CompetitionCriteria;
  analysisTimezone?: string;
  scheduledUpdates?: CompetitionScheduledUpdates;
};

// ============================================================================
// Create
// ============================================================================

/**
 * Create a new competition in the database
 *
 * @param prisma - Prisma client instance
 * @param input - Competition creation input with parsed criteria
 * @returns Created competition with parsed criteria
 */
export async function createCompetition(
  prisma: Db,
  input: CreateCompetitionInput,
): Promise<CompetitionWithCriteria> {
  const now = new Date();
  const gameVariant = input.gameVariant ?? "MODERN";
  validateCompetitionConfiguration(input.criteria, gameVariant);

  // Extract dates based on type
  const { startDate, endDate, seasonId } = match(input.dates)
    .with({ type: "FIXED_DATES" }, (dates) => ({
      startDate: dates.startDate,
      endDate: dates.endDate,
      seasonId: null,
    }))
    .with({ type: "SEASON" }, (dates) => ({
      startDate: null,
      endDate: null,
      seasonId: dates.seasonId,
    }))
    .exhaustive();

  // Separate type from config for storage
  const { type: criteriaType, ...criteriaConfig } = input.criteria;

  const raw = await prisma.competition.create({
    data: {
      serverId: input.serverId,
      ownerId: input.ownerId,
      title: input.title,
      description: input.description,
      gameVariant,
      channelId: input.channelId,
      isCancelled: false,
      visibility: input.visibility,
      criteriaType,
      criteriaConfig: JSON.stringify(criteriaConfig),
      maxParticipants: input.maxParticipants,
      analysisTimezone: input.analysisTimezone ?? DEFAULT_SCHEDULE_TIMEZONE,
      startDate,
      endDate,
      seasonId,
      scheduledUpdatesEnabled: input.scheduledUpdates?.enabled ?? false,
      updateCronExpression:
        input.scheduledUpdates?.cronExpression ?? DEFAULT_COMPETITION_CRON,
      scheduleTimezone:
        input.scheduledUpdates?.timezone ?? DEFAULT_SCHEDULE_TIMEZONE,
      creatorDiscordId: input.ownerId,
      createdTime: now,
      updatedTime: now,
    },
    include: competitionWithSeasonInclude,
  });

  return parseCompetition(raw);
}

// ============================================================================
// Read
// ============================================================================

/**
 * Get competition by ID scoped to one Discord server.
 */
export async function getGuildCompetitionById(
  prisma: Db,
  id: number,
  serverId: DiscordGuildId,
): Promise<CompetitionWithCriteria | undefined> {
  const raw = await prisma.competition.findUnique({
    where: { id, serverId },
    include: competitionWithSeasonInclude,
  });

  return raw ? parseCompetition(raw) : undefined;
}

/**
 * Get competition by ID without guild scoping (for global/internal lookups).
 *
 * @param prisma - Unscoped Prisma client instance
 * @param id - Competition ID
 * @returns Competition with parsed criteria, or undefined if not found
 */
export async function getCompetitionById(
  prisma: UnscopedDb,
  id: number,
): Promise<CompetitionWithCriteria | undefined> {
  const raw = await prisma.competition.findUnique({
    where: { id },
    include: competitionWithSeasonInclude,
  });

  return raw ? parseCompetition(raw) : undefined;
}

/**
 * Get all competitions for a server
 *
 * @param prisma - Prisma client instance
 * @param serverId - Discord server ID
 * @param options - Filter options
 * @returns Array of competitions with parsed criteria
 */
export async function getCompetitionsByServer(
  prisma: ExtendedPrismaClient,
  serverId: DiscordGuildId,
  options?: {
    activeOnly?: boolean;
    ownerId?: DiscordAccountId;
    now?: Date;
  },
): Promise<CompetitionWithCriteria[]> {
  const now = options?.now ?? new Date();

  const raw = await prisma.competition.findMany({
    where: {
      serverId,
      ...(options?.ownerId && { ownerId: options.ownerId }),
      ...(options?.activeOnly === true && activeOnlyWhere(now)),
    },
    orderBy: {
      createdTime: "desc",
    },
    include: competitionWithSeasonInclude,
  });

  return raw.map((item) => parseCompetition(item));
}

/**
 * Cursor-paginated variant of {@link getCompetitionsByServer} for the web UI.
 * Kept separate so Discord/cron callers that expect a bare array are
 * unaffected. Cursor is the competition `id`; `id desc` is the stable
 * tiebreaker alongside the `createdTime desc` ordering.
 */
export async function getCompetitionsByServerPaginated(
  prisma: ExtendedPrismaClient,
  serverId: DiscordGuildId,
  options: {
    activeOnly?: boolean;
    ownerId?: DiscordAccountId;
    limit: number;
    cursor?: number;
    now?: Date;
  },
): Promise<{ items: CompetitionWithCriteria[]; nextCursor: number | null }> {
  const now = options.now ?? new Date();

  const raw = await prisma.competition.findMany({
    where: {
      serverId,
      ...(options.ownerId && { ownerId: options.ownerId }),
      ...(options.activeOnly === true && activeOnlyWhere(now)),
    },
    orderBy: [{ createdTime: "desc" }, { id: "desc" }],
    include: competitionWithSeasonInclude,
    take: options.limit + 1,
    ...(options.cursor === undefined
      ? {}
      : { cursor: { id: options.cursor }, skip: 1 }),
  });

  const page = raw.slice(0, options.limit);
  const hasMore = raw.length > options.limit;
  // Cursor must be the LAST returned row's id: the next page uses
  // `cursor + skip:1` to resume strictly after it. Using the peeked overflow
  // row would skip that row entirely.
  return {
    items: page.map((item) => parseCompetition(item)),
    nextCursor: hasMore ? (page.at(-1)?.id ?? null) : null,
  };
}

/**
 * Get all active competitions across all servers
 * Used for cron jobs that need to process all active competitions
 *
 * @param prisma - Prisma client instance
 * @returns Array of active competitions with parsed criteria
 */
export async function getActiveCompetitions(
  prisma: UnscopedPrismaClient,
  now = new Date(),
): Promise<CompetitionWithCriteria[]> {
  const raw = await prisma.competition.findMany({
    where: activeOnlyWhere(now),
    orderBy: {
      createdTime: "desc",
    },
    include: competitionWithSeasonInclude,
  });

  return raw.map((item) => parseCompetition(item));
}

/**
 * Get competitions whose scheduled leaderboard update is due.
 *
 * A row is due when it has been activated (`startProcessedAt` set), has not
 * ended (`endProcessedAt` is null), is not cancelled, and either:
 *   - `nextScheduledUpdateAt` is at or before `now`, or
 *   - `nextScheduledUpdateAt` is null (self-heal path for rows that never had
 *     a scheduled time computed — e.g. migration race or missed lifecycle
 *     initialization).
 */
export async function getDueCompetitions(
  prisma: UnscopedPrismaClient,
  now: Date,
): Promise<CompetitionWithCriteria[]> {
  const raw = await prisma.competition.findMany({
    where: {
      AND: [
        activeOnlyWhere(now),
        { scheduledUpdatesEnabled: true },
        { startProcessedAt: { not: null } },
        {
          OR: [
            { nextScheduledUpdateAt: { lte: now } },
            { nextScheduledUpdateAt: null },
          ],
        },
      ],
    },
    orderBy: {
      nextScheduledUpdateAt: "asc",
    },
    include: competitionWithSeasonInclude,
  });

  return raw.map((item) => parseCompetition(item));
}

// ============================================================================
// Update
// ============================================================================

/**
 * Input for updating a competition
 * All fields are optional - only provided fields will be updated
 */
export type UpdateCompetitionInput = {
  title?: string;
  description?: string;
  gameVariant?: CompetitionGameVariant;
  channelId?: DiscordChannelId;
  visibility?: CompetitionVisibility;
  maxParticipants?: number;
  dates?: CompetitionDates;
  criteria?: CompetitionCriteria;
  analysisTimezone?: string;
};

/**
 * Update a competition
 *
 * @param prisma - Prisma client instance
 * @param id - Competition ID
 * @param input - Fields to update
 * @returns Updated competition with parsed criteria
 * @throws {Error} if competition not found
 */
export async function updateCompetition(
  prisma: Db,
  id: number,
  input: UpdateCompetitionInput,
): Promise<CompetitionWithCriteria> {
  const now = new Date();

  // Build update data object
  const updateData: {
    title?: string;
    description?: string;
    gameVariant?: CompetitionGameVariant;
    channelId?: DiscordChannelId;
    visibility?: CompetitionVisibility;
    maxParticipants?: number;
    startDate?: Date | null;
    endDate?: Date | null;
    seasonId?: SeasonId | null;
    criteriaType?: CompetitionCriteria["type"];
    criteriaConfig?: string;
    analysisTimezone?: string;
    updatedTime: Date;
  } = {
    updatedTime: now,
    ...(input.analysisTimezone === undefined
      ? {}
      : { analysisTimezone: input.analysisTimezone }),
  };

  // Add simple fields if provided
  if (input.title !== undefined) {
    updateData.title = input.title;
  }
  if (input.description !== undefined) {
    updateData.description = input.description;
  }
  if (input.gameVariant !== undefined) {
    updateData.gameVariant = input.gameVariant;
  }
  if (input.channelId !== undefined) {
    updateData.channelId = input.channelId;
  }
  if (input.visibility !== undefined) {
    updateData.visibility = input.visibility;
  }
  if (input.maxParticipants !== undefined) {
    updateData.maxParticipants = input.maxParticipants;
  }

  // Handle dates if provided
  if (input.dates !== undefined) {
    const dates = match(input.dates)
      .with({ type: "FIXED_DATES" }, (d) => ({
        startDate: d.startDate,
        endDate: d.endDate,
        seasonId: null,
      }))
      .with({ type: "SEASON" }, (d) => ({
        startDate: null,
        endDate: null,
        seasonId: d.seasonId,
      }))
      .exhaustive();

    updateData.startDate = dates.startDate;
    updateData.endDate = dates.endDate;
    updateData.seasonId = dates.seasonId;
  }

  // Handle criteria if provided
  if (input.criteria !== undefined) {
    const { type: criteriaType, ...criteriaConfig } = input.criteria;
    updateData.criteriaType = criteriaType;
    updateData.criteriaConfig = JSON.stringify(criteriaConfig);
  }

  const raw = await prisma.competition.update({
    where: { id },
    data: updateData,
    include: competitionWithSeasonInclude,
  });

  return parseCompetition(raw);
}

/**
 * Get competitions by channel ID
 *
 * Useful for finding competitions when a channel is deleted
 *
 * @param prisma - Prisma client instance
 * @param channelId - Discord channel ID
 * @returns List of competitions using this channel
 */
export async function getCompetitionsByChannelId(
  prisma: UnscopedPrismaClient,
  channelId: DiscordChannelId,
): Promise<CompetitionWithCriteria[]> {
  const raw = await prisma.competition.findMany({
    where: {
      channelId,
    },
    include: competitionWithSeasonInclude,
  });

  return raw.map((item) => parseCompetition(item));
}

/**
 * Cancel a competition by setting isCancelled flag
 *
 * @param prisma - Prisma client instance
 * @param id - Competition ID
 * @returns Updated competition with parsed criteria
 * @throws {Error} if competition not found
 */
export async function cancelCompetition(
  prisma: ExtendedPrismaClient,
  id: number,
): Promise<CompetitionWithCriteria> {
  const now = new Date();

  const raw = await prisma.competition.update({
    where: { id },
    data: {
      isCancelled: true,
      updatedTime: now,
    },
    include: competitionWithSeasonInclude,
  });

  return parseCompetition(raw);
}
