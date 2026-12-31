import {
  CompetitionIdSchema,
  type CompetitionWithCriteria,
} from "@scout-for-lol/data";
import {
  testAccountId,
  testChannelId,
  testGuildId,
} from "#src/testing/test-ids.ts";

/**
 * Create a test competition with sensible defaults
 */
export function createTestCompetition(
  overrides: Partial<CompetitionWithCriteria> = {},
): CompetitionWithCriteria {
  return {
    id: CompetitionIdSchema.parse(1),
    serverId: testGuildId("12300"),
    ownerId: testAccountId("123"),
    title: "Test Competition",
    description: "A test competition for unit tests",
    channelId: testChannelId("4560"),
    isCancelled: false,
    visibility: "OPEN",
    maxParticipants: 50,
    analysisTimezone: "UTC",
    startDate: new Date("2025-01-01T00:00:00Z"),
    endDate: new Date("2025-01-31T23:59:59Z"),
    seasonId: null,
    startProcessedAt: null,
    endProcessedAt: null,
    updateCronExpression: null,
    nextScheduledUpdateAt: null,
    lastScheduledUpdateAt: null,
    startNotifiedAt: null,
    endNotifiedAt: null,
    startNotificationMessageId: null,
    endNotificationMessageId: null,
    creatorDiscordId: testAccountId("789"),
    createdTime: new Date("2024-12-01T00:00:00Z"),
    updatedTime: new Date("2024-12-01T00:00:00Z"),
    criteria: {
      type: "MOST_GAMES_PLAYED",
      queues: ["solo"],
    },
    ...overrides,
    gameVariant: overrides.gameVariant ?? "MODERN",
    scheduledUpdatesEnabled: overrides.scheduledUpdatesEnabled ?? false,
    scheduleTimezone: overrides.scheduleTimezone ?? "UTC",
  };
}
