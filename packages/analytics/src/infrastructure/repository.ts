import type { AnalyticsFacet } from "@shepherdjerred/ops-model/facets.ts";
import type { NormalizedEvent, PersonAction } from "#domain/normalize.ts";
import type {
  AiReferralsInput,
  AiReferralsOutput,
  DashboardInput,
  DashboardOutput,
  DashboardTableCell,
  FrictionInput,
  FrictionOutput,
  FunnelInput,
  FunnelOutput,
  LiveEventsInput,
  LiveEventsOutput,
  OpsFacetInput,
  OverviewInput,
  OverviewOutput,
  PublicSite,
  RetentionInput,
  RetentionOutput,
  SchemaInput,
  SchemaOutput,
  SessionTimelineInput,
  SessionTimelineOutput,
  SqlQueryInput,
  SqlQueryOutput,
  TrendsInput,
  TrendsOutput,
} from "#shared/contract.ts";
import type { DiscordArchiveStats } from "#infrastructure/discord-archive-stats.ts";
import type {
  DiscordArchiveDailyStatsSyncPayload,
  DiscordArchiveDailyStatsSyncResult,
  DiscordArchiveMembersSyncPayload,
  DiscordArchiveMembersSyncResult,
  PinterestAttributionInput,
  PinterestAttributionOutput,
  PinterestSyncPayload,
  PinterestSyncResult,
} from "#shared/ingest-contract.ts";

export type SiteSeedInput = {
  readonly siteKey: string;
  readonly hostname: string;
  readonly aliases: readonly string[];
  readonly writeToken: string;
};

export type IngestResult = {
  readonly inserted: number;
  readonly duplicates: number;
};

export type StormLandingDay = {
  readonly day: string;
  readonly visits: number;
  readonly copies: number;
};

export type StormProductStats = {
  readonly activePlayers: {
    readonly dailyPlayers: number;
    readonly weeklyPlayers: number;
    readonly monthlyPlayers: number;
  };
  readonly dailyNewReturning: readonly {
    readonly day: string;
    readonly newPlayers: number;
    readonly returningPlayers: number;
  }[];
  readonly dailyPlaytime: readonly {
    readonly day: string;
    readonly connectedHours: number;
    readonly activeHours: number;
  }[];
  readonly playtimeByMode: readonly {
    readonly mode: string;
    readonly connectedHours: number;
    readonly activeHours: number;
    readonly uniquePlayers: number;
  }[];
  readonly completedSessions: {
    readonly sessions: number;
    readonly meanConnectedMinutes: number;
    readonly meanActiveMinutes: number;
  };
  readonly firstSessions: {
    readonly completedFirstSessions: number;
    readonly meanActiveMinutes: number;
    readonly reachedTenActiveMinutes: number;
  };
  readonly features: readonly {
    readonly feature: string;
    readonly action: string;
    readonly interactions: number;
    readonly uniquePlayers: number;
  }[];
  readonly voiceChat: {
    readonly connectedPlayers: number;
    readonly adoptionPercent: number;
    readonly speakingPlayers: number;
    readonly connectedHours: number;
    readonly speakingMinutes: number;
    readonly groupsCreated: number;
    readonly groupsJoined: number;
  };
  readonly discordInvites: readonly {
    readonly surface: string;
    readonly category: string;
    readonly code: string;
    readonly totalUses: number;
    readonly periodJoins: number;
    readonly webClicks: number;
  }[];
};

export type WebsiteBreakdownTables = {
  readonly locations: readonly Readonly<Record<string, DashboardTableCell>>[];
  readonly browsers: readonly Readonly<Record<string, DashboardTableCell>>[];
};

export type AnalyticsRepository = {
  readonly ping: () => Promise<boolean>;
  readonly close: () => Promise<void>;
  readonly seedSites: (sites: readonly SiteSeedInput[]) => Promise<number>;
  readonly listSites: () => Promise<PublicSite[]>;
  readonly validateWriteToken: (
    siteKey: string | null,
    token: string,
  ) => Promise<boolean>;
  readonly ingestEvents: (
    events: readonly NormalizedEvent[],
    personActions: readonly PersonAction[],
  ) => Promise<IngestResult>;
  readonly getOverview: (
    input: OverviewInput,
    now?: Date,
  ) => Promise<OverviewOutput>;
  readonly getOpsFacet: (
    input?: OpsFacetInput,
    now?: Date,
  ) => Promise<AnalyticsFacet>;
  readonly getTrends: (input: TrendsInput, now?: Date) => Promise<TrendsOutput>;
  readonly getFunnel: (input: FunnelInput, now?: Date) => Promise<FunnelOutput>;
  readonly getRetention: (
    input: RetentionInput,
    now?: Date,
  ) => Promise<RetentionOutput>;
  readonly getStormLandingDays: (
    now: Date,
  ) => Promise<readonly StormLandingDay[]>;
  readonly getStormProductStats: (
    days: number,
    stage: string,
    now?: Date,
  ) => Promise<StormProductStats>;
  readonly getWebsiteBreakdowns: (
    days: number,
    siteKey: string | undefined,
    stage: string,
    now?: Date,
  ) => Promise<WebsiteBreakdownTables>;
  readonly getDashboard: (
    input: DashboardInput,
    now?: Date,
  ) => Promise<DashboardOutput>;
  readonly getFriction: (
    input: FrictionInput,
    now?: Date,
  ) => Promise<FrictionOutput>;
  readonly getSessionTimeline: (
    input: SessionTimelineInput,
  ) => Promise<SessionTimelineOutput | null>;
  readonly getLiveEvents: (input: LiveEventsInput) => Promise<LiveEventsOutput>;
  readonly getSchema: (input: SchemaInput, now?: Date) => Promise<SchemaOutput>;
  readonly executeReadOnlySql: (
    input: SqlQueryInput,
  ) => Promise<SqlQueryOutput>;
  readonly getPinterestAttribution: (
    input: PinterestAttributionInput,
    now?: Date,
  ) => Promise<PinterestAttributionOutput>;
  readonly getAiReferrals: (
    input: AiReferralsInput,
    now?: Date,
  ) => Promise<AiReferralsOutput>;
  readonly upsertPinterestSync: (
    payload: PinterestSyncPayload,
  ) => Promise<PinterestSyncResult>;
  readonly replaceDiscordArchiveDailyStats: (
    payload: DiscordArchiveDailyStatsSyncPayload,
  ) => Promise<DiscordArchiveDailyStatsSyncResult>;
  readonly upsertDiscordArchiveMembers: (
    payload: DiscordArchiveMembersSyncPayload,
  ) => Promise<DiscordArchiveMembersSyncResult>;
  readonly getDiscordArchiveStats: (
    guildKey: string,
  ) => Promise<DiscordArchiveStats>;
  readonly ensurePartitions: (monthsAhead: number) => Promise<number>;
  readonly dropExpiredPartitions: (
    retentionMonths: number,
    now?: Date,
  ) => Promise<string[]>;
  readonly refreshDailyRollups: (days: number, now?: Date) => Promise<number>;
};
