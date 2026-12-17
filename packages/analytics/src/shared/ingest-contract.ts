import { z } from "zod";

export const DEFAULT_ADMIN_PORT = 7460;
export const DEFAULT_INGEST_PORT = 7461;
export const DEFAULT_PUBLIC_INGEST_ORIGIN = "https://t.sjer.red";
export const DEFAULT_TAILNET_CONSOLE_ORIGIN =
  "https://analytics.tailnet-1a49.ts.net";
export const MAX_CAPTURE_BODY_BYTES = 256 * 1024;
export const MAX_EVENTS_PER_BATCH = 500;
export const MAX_SQL_ROWS = 1000;

export const EventPropertiesSchema = z.record(z.string(), z.unknown());
export type EventProperties = z.infer<typeof EventPropertiesSchema>;

export const AnalyticsSiteConfigEntrySchema = z.object({
  key: z.string().min(1),
  hostname: z.string().min(1),
  aliases: z.array(z.string().min(1)).optional(),
  sessionReplay: z.boolean().optional(),
  marketing: z
    .object({
      pinterestTagId: z.string().optional(),
      redditPixelId: z.string().optional(),
    })
    .optional(),
});
export type AnalyticsSiteConfigEntry = z.infer<
  typeof AnalyticsSiteConfigEntrySchema
>;

export const AnalyticsSitesConfigSchema = z.object({
  provider: z.string().optional(),
  projectToken: z.string().optional(),
  apiHost: z.string().optional(),
  assetHost: z.string().optional(),
  proxyHost: z.string().optional(),
  sites: z.array(AnalyticsSiteConfigEntrySchema),
  excludedHosts: z
    .array(
      z.object({
        hostname: z.string().min(1),
        classification: z.string().min(1),
        reason: z.string().min(1),
      }),
    )
    .optional(),
});
export type AnalyticsSitesConfig = z.infer<typeof AnalyticsSitesConfigSchema>;

/** Native /v1/capture wire event. */
export const NativeCaptureEventSchema = z.object({
  event: z.string().min(1).max(128),
  distinctId: z.string().min(1).max(256).optional(),
  distinct_id: z.string().min(1).max(256).optional(),
  anonDistinctId: z.string().min(1).max(256).optional(),
  anon_distinct_id: z.string().min(1).max(256).optional(),
  sessionId: z.string().min(1).max(128).optional(),
  session_id: z.string().min(1).max(128).optional(),
  insertId: z.string().min(1).max(128).optional(),
  insert_id: z.string().min(1).max(128).optional(),
  event_id: z.string().min(1).max(128).optional(),
  timestamp: z.union([z.string(), z.number()]).optional(),
  siteKey: z.string().min(1).max(64).optional(),
  site_key: z.string().min(1).max(64).optional(),
  stage: z.string().min(1).max(32).optional(),
  source: z.string().min(1).max(32).optional(),
  host: z.string().max(255).optional(),
  pathname: z.string().max(2048).optional(),
  referrer: z.string().max(2048).optional(),
  referrerDomain: z.string().max(255).optional(),
  utmSource: z.string().max(128).optional(),
  utmMedium: z.string().max(128).optional(),
  utmCampaign: z.string().max(128).optional(),
  utmContent: z.string().max(128).optional(),
  guildId: z.string().max(128).optional(),
  lcpMs: z.number().nonnegative().optional(),
  inpMs: z.number().nonnegative().optional(),
  cls: z.number().nonnegative().optional(),
  fcpMs: z.number().nonnegative().optional(),
  dwellMs: z.number().int().nonnegative().optional(),
  maxScrollPct: z.number().int().min(0).max(100).optional(),
  disableGeoip: z.boolean().optional(),
  disable_geoip: z.boolean().optional(),
  properties: EventPropertiesSchema.optional(),
  $set: EventPropertiesSchema.optional(),
  $set_once: EventPropertiesSchema.optional(),
});
export type NativeCaptureEvent = z.infer<typeof NativeCaptureEventSchema>;

const NativeCaptureEnvelopeBaseSchema = z.object({
  siteKey: z.string().min(1).max(64).optional(),
  site_key: z.string().min(1).max(64).optional(),
  token: z.string().min(1).max(256).optional(),
  sentAt: z.union([z.string(), z.number()]).optional(),
  sent_at: z.union([z.string(), z.number()]).optional(),
});

export const NativeCaptureRequestSchema = z.union([
  NativeCaptureEnvelopeBaseSchema.extend({
    batch: z.array(NativeCaptureEventSchema).min(1).max(MAX_EVENTS_PER_BATCH),
  }),
  NativeCaptureEnvelopeBaseSchema.extend({
    events: z.array(NativeCaptureEventSchema).min(1).max(MAX_EVENTS_PER_BATCH),
  }),
  NativeCaptureEventSchema.extend({
    token: z.string().min(1).max(256).optional(),
  }),
]);
export type NativeCaptureRequest = z.infer<typeof NativeCaptureRequestSchema>;

/** Pinterest Ads sync payload posted by Temporal. */
export const PinterestEntityInputSchema = z.object({
  entityType: z.enum(["campaign", "ad_group", "ad"]),
  entityId: z.string().min(1).max(128),
  parentId: z.string().max(128).nullable().optional(),
  name: z.string().min(1).max(256),
  status: z.string().min(1).max(64),
  objectiveType: z.string().max(64).nullable().optional(),
  utmCampaign: z.string().max(128).nullable().optional(),
  utmContent: z.string().max(128).nullable().optional(),
  metadata: EventPropertiesSchema.optional(),
});
export type PinterestEntityInput = z.infer<typeof PinterestEntityInputSchema>;

export const PinterestDailyMetricInputSchema = z.object({
  day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/u),
  entityType: z.enum(["campaign", "ad_group", "ad"]),
  entityId: z.string().min(1).max(128),
  impressions: z.number().int().nonnegative(),
  clicks: z.number().int().nonnegative(),
  outboundClicks: z.number().int().nonnegative().default(0),
  spendMicros: z.number().int().nonnegative(),
  conversions: z.number().int().nonnegative().default(0),
  ctr: z.number().nonnegative().nullable().optional(),
  cpcMicros: z.number().int().nonnegative().nullable().optional(),
});
export type PinterestDailyMetricInput = z.infer<
  typeof PinterestDailyMetricInputSchema
>;

export const PinterestSyncPayloadSchema = z.object({
  entities: z.array(PinterestEntityInputSchema).max(5000).default([]),
  dailyMetrics: z
    .array(PinterestDailyMetricInputSchema)
    .max(20_000)
    .default([]),
});
export type PinterestSyncPayload = z.infer<typeof PinterestSyncPayloadSchema>;

export const PinterestSyncResultSchema = z.object({
  entitiesUpserted: z.number().int().nonnegative(),
  metricsUpserted: z.number().int().nonnegative(),
});
export type PinterestSyncResult = z.infer<typeof PinterestSyncResultSchema>;

export const MaintenanceRequestSchema = z.object({
  monthsAhead: z.number().int().min(1).max(12).default(4),
  retentionMonths: z.number().int().min(1).max(60).default(13),
  rollupDays: z.number().int().min(1).max(90).default(7),
});
export type MaintenanceRequest = z.infer<typeof MaintenanceRequestSchema>;

export const MaintenanceResultSchema = z.object({
  partitionsCreated: z.number().int().nonnegative(),
  partitionsDropped: z.array(z.string()),
  rollupsRefreshed: z.number().int().nonnegative(),
});
export type MaintenanceResult = z.infer<typeof MaintenanceResultSchema>;

/** The Storm per-surface Discord invite snapshot posted by Temporal. */
export const StormDiscordInviteSnapshotInputSchema = z.object({
  surface: z.string().min(1).max(64),
  category: z.string().min(1).max(64),
  code: z.string().min(1).max(64),
  uses: z.number().int().nonnegative(),
  inviter: z.string().max(128).nullable().optional(),
});
export type StormDiscordInviteSnapshotInput = z.infer<
  typeof StormDiscordInviteSnapshotInputSchema
>;

export const StormDiscordInvitesSyncPayloadSchema = z.object({
  capturedAt: z.iso.datetime(),
  guildId: z.string().regex(/^\d+$/u),
  invites: z.array(StormDiscordInviteSnapshotInputSchema).max(200),
});
export type StormDiscordInvitesSyncPayload = z.infer<
  typeof StormDiscordInvitesSyncPayloadSchema
>;

export const StormDiscordInvitesSyncResultSchema = z.object({
  inserted: z.number().int().nonnegative(),
  duplicates: z.number().int().nonnegative(),
});
export type StormDiscordInvitesSyncResult = z.infer<
  typeof StormDiscordInvitesSyncResultSchema
>;

/**
 * Discord guild archive aggregates posted by Temporal after the daily archive.
 * Tables are keyed by `guildKey` (for example "tsmc"); days are UTC dates.
 */
export const DISCORD_ARCHIVE_MAX_RANGE_DAYS = 31;
export const DISCORD_ARCHIVE_MAX_CHANNEL_DAYS = 10_000;
export const DISCORD_ARCHIVE_MAX_AUTHOR_DAYS = 25_000;
export const DISCORD_ARCHIVE_MAX_MEMBERS_PER_CHUNK = 1000;

const DiscordSnowflakeSchema = z.string().regex(/^\d{17,20}$/u);
const DiscordGuildKeySchema = z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/u);
const ArchiveCountSchema = z.number().int().nonnegative().max(2_147_483_647);
const ArchiveDaySchema = z.iso.date();

export const DiscordArchiveGuildDayInputSchema = z.strictObject({
  day: ArchiveDaySchema,
  messages: ArchiveCountSchema,
  activeAuthors: ArchiveCountSchema,
  newAuthors: ArchiveCountSchema,
  joins: ArchiveCountSchema,
  leaves: ArchiveCountSchema,
  memberCount: ArchiveCountSchema.nullable(),
  deletedMessages: ArchiveCountSchema,
});
export type DiscordArchiveGuildDayInput = z.infer<
  typeof DiscordArchiveGuildDayInputSchema
>;

export const DiscordArchiveChannelDayInputSchema = z.strictObject({
  day: ArchiveDaySchema,
  channelId: DiscordSnowflakeSchema,
  channelName: z.string().min(1).max(100),
  parentId: DiscordSnowflakeSchema.nullable(),
  messages: ArchiveCountSchema,
  activeAuthors: ArchiveCountSchema,
});
export type DiscordArchiveChannelDayInput = z.infer<
  typeof DiscordArchiveChannelDayInputSchema
>;

export const DiscordArchiveAuthorDayInputSchema = z.strictObject({
  day: ArchiveDaySchema,
  authorId: DiscordSnowflakeSchema,
  messages: ArchiveCountSchema,
});
export type DiscordArchiveAuthorDayInput = z.infer<
  typeof DiscordArchiveAuthorDayInputSchema
>;

function addDuplicateKeyIssues(
  ctx: z.RefinementCtx,
  path: string,
  keys: readonly string[],
): void {
  const seen = new Set<string>();
  keys.forEach((key, index) => {
    if (seen.has(key)) {
      ctx.addIssue({
        code: "custom",
        message: `${path}[${String(index)}] duplicates key ${key}`,
        path: [path, index],
      });
    }
    seen.add(key);
  });
}

function addOutOfRangeDayIssues(
  ctx: z.RefinementCtx,
  path: string,
  rows: readonly { readonly day: string }[],
  range: { readonly start: string; readonly end: string },
): void {
  rows.forEach((row, index) => {
    if (row.day < range.start || row.day > range.end) {
      ctx.addIssue({
        code: "custom",
        message: `${path}[${String(index)}].day ${row.day} is outside ${range.start}..${range.end}`,
        path: [path, index, "day"],
      });
    }
  });
}

/** Inclusive number of UTC days between two YYYY-MM-DD strings. */
export function discordArchiveRangeDays(
  rangeStartDay: string,
  rangeEndDay: string,
): number {
  const ms = Date.parse(rangeEndDay) - Date.parse(rangeStartDay);
  return Math.round(ms / 86_400_000) + 1;
}

/**
 * Replaces all guild/channel/author daily rows for `guildKey` inside
 * `[rangeStartDay, rangeEndDay]` with the payload rows. Days with no activity
 * are expressed by omission and cleared by the replace, so the producer chunks
 * by day range (at most DISCORD_ARCHIVE_MAX_RANGE_DAYS days per request).
 */
export const DiscordArchiveDailyStatsSyncPayloadSchema = z
  .strictObject({
    guildKey: DiscordGuildKeySchema,
    guildId: DiscordSnowflakeSchema,
    snapshotId: z.uuid(),
    rangeStartDay: ArchiveDaySchema,
    rangeEndDay: ArchiveDaySchema,
    guildDays: z
      .array(DiscordArchiveGuildDayInputSchema)
      .max(DISCORD_ARCHIVE_MAX_RANGE_DAYS),
    channelDays: z
      .array(DiscordArchiveChannelDayInputSchema)
      .max(DISCORD_ARCHIVE_MAX_CHANNEL_DAYS),
    authorDays: z
      .array(DiscordArchiveAuthorDayInputSchema)
      .max(DISCORD_ARCHIVE_MAX_AUTHOR_DAYS),
  })
  .superRefine((payload, ctx) => {
    const { rangeStartDay, rangeEndDay } = payload;
    if (rangeStartDay > rangeEndDay) {
      ctx.addIssue({
        code: "custom",
        message: "rangeStartDay must not be after rangeEndDay",
        path: ["rangeStartDay"],
      });
      return;
    }
    if (
      discordArchiveRangeDays(rangeStartDay, rangeEndDay) >
      DISCORD_ARCHIVE_MAX_RANGE_DAYS
    ) {
      ctx.addIssue({
        code: "custom",
        message: `range exceeds ${String(DISCORD_ARCHIVE_MAX_RANGE_DAYS)} days`,
        path: ["rangeEndDay"],
      });
    }
    addOutOfRangeDayIssues(ctx, "guildDays", payload.guildDays, {
      start: rangeStartDay,
      end: rangeEndDay,
    });
    addOutOfRangeDayIssues(ctx, "channelDays", payload.channelDays, {
      start: rangeStartDay,
      end: rangeEndDay,
    });
    addOutOfRangeDayIssues(ctx, "authorDays", payload.authorDays, {
      start: rangeStartDay,
      end: rangeEndDay,
    });
    addDuplicateKeyIssues(
      ctx,
      "guildDays",
      payload.guildDays.map((row) => row.day),
    );
    addDuplicateKeyIssues(
      ctx,
      "channelDays",
      payload.channelDays.map((row) => `${row.day}/${row.channelId}`),
    );
    addDuplicateKeyIssues(
      ctx,
      "authorDays",
      payload.authorDays.map((row) => `${row.day}/${row.authorId}`),
    );
  });
export type DiscordArchiveDailyStatsSyncPayload = z.infer<
  typeof DiscordArchiveDailyStatsSyncPayloadSchema
>;

export const DiscordArchiveDailyStatsSyncResultSchema = z.strictObject({
  days: z.number().int().positive(),
  guildRows: z.number().int().nonnegative(),
  channelRows: z.number().int().nonnegative(),
  authorRows: z.number().int().nonnegative(),
});
export type DiscordArchiveDailyStatsSyncResult = z.infer<
  typeof DiscordArchiveDailyStatsSyncResultSchema
>;

export const DiscordArchiveMemberInputSchema = z.strictObject({
  userId: DiscordSnowflakeSchema,
  username: z.string().min(1).max(128),
  globalName: z.string().max(128).nullable(),
  bot: z.boolean(),
  joinedAt: z.iso.datetime().nullable(),
  roleIds: z.array(DiscordSnowflakeSchema).max(250),
});
export type DiscordArchiveMemberInput = z.infer<
  typeof DiscordArchiveMemberInputSchema
>;

/**
 * One chunk of a full member-list snapshot. Members present are upserted and
 * marked as seen in `snapshotId` (clearing `left_at`). The producer sends
 * `final: true` with the last chunk of the snapshot; members of the guild not
 * seen in `snapshotId` and not yet marked as left are then marked left at
 * `capturedAt`.
 */
export const DiscordArchiveMembersSyncPayloadSchema = z
  .strictObject({
    guildKey: DiscordGuildKeySchema,
    guildId: DiscordSnowflakeSchema,
    snapshotId: z.uuid(),
    capturedAt: z.iso.datetime(),
    members: z
      .array(DiscordArchiveMemberInputSchema)
      .max(DISCORD_ARCHIVE_MAX_MEMBERS_PER_CHUNK),
    final: z.boolean(),
  })
  .superRefine((payload, ctx) => {
    addDuplicateKeyIssues(
      ctx,
      "members",
      payload.members.map((member) => member.userId),
    );
  });
export type DiscordArchiveMembersSyncPayload = z.infer<
  typeof DiscordArchiveMembersSyncPayloadSchema
>;

export const DiscordArchiveMembersSyncResultSchema = z.strictObject({
  upserted: z.number().int().nonnegative(),
  markedLeft: z.number().int().nonnegative(),
});
export type DiscordArchiveMembersSyncResult = z.infer<
  typeof DiscordArchiveMembersSyncResultSchema
>;

/** Pinterest Ads attribution. */
export const PinterestAttributionInputSchema = z
  .object({
    days: z.number().int().min(1).max(365).default(30),
    campaignId: z.string().min(1).max(128).optional(),
    siteKey: z.string().min(1).max(128).optional(),
  })
  .default({ days: 30 });
export type PinterestAttributionInput = z.infer<
  typeof PinterestAttributionInputSchema
>;

const NonNegativeIntSchema = z.number().int().nonnegative();

const PinterestAttributionMetricsSchema = z.object({
  impressions: NonNegativeIntSchema,
  clicks: NonNegativeIntSchema,
  outboundClicks: NonNegativeIntSchema,
  spendUsd: z.number().nonnegative(),
  sessions: NonNegativeIntSchema,
  getStartedClicks: NonNegativeIntSchema,
  guildInstalls: NonNegativeIntSchema,
  trafficAvailable: z.boolean().default(false),
});

export const PinterestCampaignRowSchema =
  PinterestAttributionMetricsSchema.extend({
    entityId: z.string(),
    name: z.string(),
    status: z.string(),
    utmCampaign: z.string().nullable(),
    pageviews: NonNegativeIntSchema,
    conversions: NonNegativeIntSchema,
    ctr: z.number().nullable(),
    cpcUsd: z.number().nullable(),
    costPerInstallUsd: z.number().nullable(),
  });
export type PinterestCampaignRow = z.infer<typeof PinterestCampaignRowSchema>;

export const PinterestDailyRowSchema = PinterestAttributionMetricsSchema.extend(
  {
    day: z.string(),
  },
);
export type PinterestDailyRow = z.infer<typeof PinterestDailyRowSchema>;

export const PinterestAttributionOutputSchema = z.object({
  windowDays: z.number().int().positive(),
  adMetricsScope: z.enum(["account", "campaign", "unknown"]).default("unknown"),
  trafficSiteKey: z.string().nullable().default(null),
  installAttributionAvailable: z.boolean().default(false),
  // Public ingest does not authenticate event provenance; these are self-reported signals.
  observedScoutPinterestInstalls: z
    .object({
      total: NonNegativeIntSchema,
    })
    .nullable()
    .default(null),
  summary: PinterestAttributionMetricsSchema.extend({
    blendedCpcUsd: z.number().nullable(),
    blendedCpiUsd: z.number().nullable(),
  }),
  campaigns: z.array(PinterestCampaignRowSchema),
  daily: z.array(PinterestDailyRowSchema),
});
export type PinterestAttributionOutput = z.infer<
  typeof PinterestAttributionOutputSchema
>;
