import type { AnalyticsFacet } from "@shepherdjerred/ops-model/facets.ts";
import type { NormalizedEvent, PersonAction } from "#domain/normalize.ts";
import type {
  AiReferralsInput,
  AiReferralsOutput,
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
import type {
  RetentionPruneRequest,
  RetentionPruneResult,
} from "#shared/retention-contract.ts";
import type {
  DashboardInput,
  DashboardOutput,
  DashboardTableCell,
} from "#shared/dashboards.ts";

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

/** Raw rows are for finding slow pages now, not for long-term history. */
export const CONSOLE_TELEMETRY_RETENTION_DAYS = 90;
export const CONSOLE_LATENCY_ROW_LIMIT = 100;

export type ConsoleTelemetryRow = {
  readonly id: string;
  readonly occurredAt: Date;
  readonly console: string;
  readonly clientId: string;
  readonly event: "console_route_view" | "console_api_slow";
  readonly route: string;
  readonly outcome: string;
  readonly durationMs: number;
  /** The wait was longer than `durationMs` can hold. */
  readonly durationCapped: boolean;
  readonly view: "load" | "navigate" | null;
  readonly procedure: string | null;
  readonly batchSize: number | null;
  readonly optional: boolean | null;
  readonly browser: string | null;
  readonly deviceType: string | null;
};

type LatencyGroup = {
  readonly console: string;
  readonly route: string;
  readonly slowestMs: number;
  /** How many waits were longer than the limit. */
  readonly capped: number;
};

type RouteLatency = LatencyGroup & {
  readonly view: string;
  readonly device: string;
  /** Views that became usable: what the percentiles are based on. */
  readonly usable: number;
  readonly p50Ms: number | null;
  readonly p95Ms: number | null;
  readonly failed: number;
  readonly abandoned: number;
  /** How long people waited before leaving. */
  readonly abandonedP50Ms: number | null;
};

type SlowCallLatency = LatencyGroup & {
  readonly procedure: string;
  readonly optional: boolean;
  readonly calls: number;
  readonly p50Ms: number;
  readonly p95Ms: number;
  readonly failed: number;
  readonly aborted: number;
};

type Groups<Row> = {
  /** Slowest first, at most `CONSOLE_LATENCY_ROW_LIMIT`. */
  readonly rows: readonly Row[];
  readonly totalGroups: number;
  readonly totalEvents: number;
};

export type ConsoleLatency = {
  readonly routes: Groups<RouteLatency>;
  readonly slowCalls: Groups<SlowCallLatency>;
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
  /** Returns how many rows were new. */
  readonly recordConsoleTelemetry: (
    rows: readonly ConsoleTelemetryRow[],
  ) => Promise<number>;
  readonly getConsoleLatency: (
    days: number,
    now?: Date,
  ) => Promise<ConsoleLatency>;
  readonly deleteExpiredConsoleTelemetry: (now?: Date) => Promise<number>;
  readonly pruneRetention: (
    input: RetentionPruneRequest,
    now?: Date,
  ) => Promise<RetentionPruneResult>;
  readonly ensurePartitions: (monthsAhead: number) => Promise<number>;
  readonly dropExpiredPartitions: (
    retentionMonths: number,
    now?: Date,
  ) => Promise<string[]>;
  readonly refreshDailyRollups: (days: number, now?: Date) => Promise<number>;
};
