import { z } from "zod";
import {
  normalizePostHogEvent,
  type NormalizedEvent,
  type PersonAction,
} from "#domain/normalize.ts";
import type { ResolvedSitesCatalog } from "#domain/sites-config.ts";
import type {
  PinterestDailyMetricInput,
  PinterestEntityInput,
} from "#shared/ingest-contract.ts";
import { loadSitesCatalog } from "./config.ts";
import {
  createDatabaseHandle,
  createPrismaAnalyticsRepository,
} from "./prisma/prisma-repository.ts";
import { toRecord } from "./prisma/prisma-sql-helpers.ts";
import type { AnalyticsRepository } from "./repository.ts";
import { DAY_MS } from "./time-helpers.ts";

const POSTHOG_API_BASE = "https://us.posthog.com";
const DEFAULT_PROJECT_ID = 549_883;
const PAGE_SIZE = 2000;

const HogqlResponseSchema = z.object({
  columns: z.array(z.string()),
  results: z.array(z.array(z.unknown())),
});

export type FetchLike = (
  input: string | URL | Request,
  init?: RequestInit,
) => Promise<Response>;

export type PostHogImportOptions = {
  readonly apiKey: string;
  readonly projectId?: number;
  readonly days: number;
  readonly dryRun: boolean;
  readonly repo: AnalyticsRepository;
  readonly catalog: ResolvedSitesCatalog;
  readonly fetchFn?: FetchLike;
  readonly now?: Date;
};

export type PostHogImportSummary = {
  readonly dryRun: boolean;
  readonly days: number;
  readonly eventsFetched: number;
  readonly eventsInserted: number;
  readonly eventsDuplicate: number;
  readonly eventsDropped: number;
  readonly pinterestEntitiesSynced: number;
  readonly pinterestMetricsSynced: number;
};

async function runHogql(options: {
  readonly fetchFn: FetchLike;
  readonly apiKey: string;
  readonly projectId: number;
  readonly query: string;
}): Promise<z.infer<typeof HogqlResponseSchema>> {
  const maxAttempts = 5;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    const response = await options.fetchFn(
      `${POSTHOG_API_BASE}/api/projects/${String(options.projectId)}/query`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${options.apiKey}`,
        },
        body: JSON.stringify({
          query: { kind: "HogQLQuery", query: options.query },
        }),
      },
    );
    if (response.ok) {
      return HogqlResponseSchema.parse(await response.json());
    }
    if (
      (response.status === 429 || response.status >= 500) &&
      attempt < maxAttempts
    ) {
      const retryAfter = Number(response.headers.get("retry-after") ?? "0");
      const delayMs =
        retryAfter > 0 ? retryAfter * 1000 : Math.min(15_000, attempt * 2000);
      await Bun.sleep(delayMs);
      continue;
    }
    const bodyText = await response.text();
    const detail = bodyText.slice(0, 400);
    throw new Error(
      `PostHog HogQL query failed with HTTP ${String(response.status)}: ${detail}`,
    );
  }
  throw new Error("PostHog HogQL query exhausted retry attempts");
}

function parseJsonObject(raw: unknown): Record<string, unknown> {
  if (typeof raw === "string" && raw.trim().startsWith("{")) {
    try {
      return toRecord(JSON.parse(raw));
    } catch {
      return {};
    }
  }
  return toRecord(raw);
}

function safeString(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0
    ? value.trim()
    : null;
}

function safeInt(value: unknown): number {
  const num = Number(value);
  return Number.isFinite(num) ? Math.max(0, Math.round(num)) : 0;
}

function normalizeHogqlRow(
  row: readonly unknown[],
  catalog: ResolvedSitesCatalog,
  now: Date,
): {
  readonly event: NormalizedEvent | null;
  readonly action: PersonAction | null;
} {
  const uuid = safeString(row[0]);
  const eventName = safeString(row[1]);
  const distinctId = safeString(row[2]);
  if (eventName === null || distinctId === null) {
    return { event: null, action: null };
  }
  const timestamp =
    typeof row[3] === "string" || typeof row[3] === "number"
      ? row[3]
      : undefined;
  const properties = parseJsonObject(row[4]);
  const normalized = normalizePostHogEvent(
    {
      event: eventName,
      distinct_id: distinctId,
      ...(timestamp === undefined ? {} : { timestamp }),
      ...(uuid === null ? {} : { uuid }),
      properties: {
        ...properties,
        $insert_id:
          safeString(properties["$insert_id"]) ??
          safeString(properties["event_id"]) ??
          (uuid === null ? undefined : `ph_${uuid}`),
      },
    },
    {
      defaultSource: "import",
      hostToSiteKey: catalog.hostToSiteKey,
      now,
    },
  );
  return normalized.status === "accepted"
    ? { event: normalized.event, action: normalized.personAction }
    : { event: null, action: null };
}

function collectNormalizedPage(
  rows: readonly (readonly unknown[])[],
  catalog: ResolvedSitesCatalog,
  now: Date,
): {
  readonly batchEvents: NormalizedEvent[];
  readonly batchActions: PersonAction[];
  readonly dropped: number;
} {
  const batchEvents: NormalizedEvent[] = [];
  const batchActions: PersonAction[] = [];
  let dropped = 0;
  for (const row of rows) {
    const normalized = normalizeHogqlRow(row, catalog, now);
    if (normalized.event === null) {
      dropped += 1;
      continue;
    }
    batchEvents.push(normalized.event);
    if (normalized.action !== null) batchActions.push(normalized.action);
  }
  return { batchEvents, batchActions, dropped };
}

function buildEventsPageQuery(options: {
  readonly startIso: string;
  readonly cursorTs: string | null;
  readonly cursorUuid: string | null;
}): string {
  const whereClause =
    options.cursorTs === null
      ? `timestamp >= parseDateTime64BestEffort('${options.startIso}', 6)`
      : options.cursorUuid === null
        ? `timestamp > parseDateTime64BestEffort('${options.cursorTs}', 6)`
        : `(timestamp > parseDateTime64BestEffort('${options.cursorTs}', 6) OR (timestamp = parseDateTime64BestEffort('${options.cursorTs}', 6) AND toString(uuid) > '${options.cursorUuid}'))`;
  return `
      SELECT uuid, event, distinct_id, timestamp, properties
      FROM events
      WHERE ${whereClause}
      ORDER BY timestamp ASC, uuid ASC
      LIMIT ${String(PAGE_SIZE)}`;
}

async function importEventsPages(options: {
  readonly fetchFn: FetchLike;
  readonly apiKey: string;
  readonly projectId: number;
  readonly startIso: string;
  readonly dryRun: boolean;
  readonly repo: AnalyticsRepository;
  readonly catalog: ResolvedSitesCatalog;
  readonly now: Date;
}): Promise<{
  readonly eventsFetched: number;
  readonly eventsInserted: number;
  readonly eventsDuplicate: number;
  readonly eventsDropped: number;
}> {
  let eventsFetched = 0;
  let eventsInserted = 0;
  let eventsDuplicate = 0;
  let eventsDropped = 0;
  let cursorTs: string | null = null;
  let cursorUuid: string | null = null;
  let pageCount = 0;

  for (;;) {
    const query = buildEventsPageQuery({
      startIso: options.startIso,
      cursorTs,
      cursorUuid,
    });

    const page = await runHogql({
      fetchFn: options.fetchFn,
      apiKey: options.apiKey,
      projectId: options.projectId,
      query,
    });
    if (page.results.length === 0) break;
    pageCount += 1;
    eventsFetched += page.results.length;

    const { batchEvents, batchActions, dropped } = collectNormalizedPage(
      page.results,
      options.catalog,
      options.now,
    );
    eventsDropped += dropped;

    if (
      !options.dryRun &&
      (batchEvents.length > 0 || batchActions.length > 0)
    ) {
      const res = await options.repo.ingestEvents(batchEvents, batchActions);
      eventsInserted += res.inserted;
      eventsDuplicate += res.duplicates;
    }

    if (pageCount % 10 === 0) {
      console.warn(
        JSON.stringify({
          message: "posthog_import_progress",
          pageCount,
          eventsFetched,
          eventsInserted,
          eventsDuplicate,
          eventsDropped,
          cursorTs,
        }),
      );
    }

    if (page.results.length < PAGE_SIZE) break;
    const lastRow = page.results.at(-1);
    const nextTs = safeString(lastRow?.[3]);
    const nextUuid = safeString(lastRow?.[0]);
    if (nextTs === null || (nextTs === cursorTs && nextUuid === cursorUuid)) {
      break;
    }
    cursorTs = nextTs;
    cursorUuid = nextUuid;
  }

  return { eventsFetched, eventsInserted, eventsDuplicate, eventsDropped };
}

async function importPinterestWarehouse(options: {
  readonly fetchFn: FetchLike;
  readonly apiKey: string;
  readonly projectId: number;
  readonly startIso: string;
  readonly dryRun: boolean;
  readonly repo: AnalyticsRepository;
}): Promise<{
  readonly pinterestEntitiesSynced: number;
  readonly pinterestMetricsSynced: number;
}> {
  try {
    const [campaignRes, metricsRes] = await Promise.all([
      runHogql({
        fetchFn: options.fetchFn,
        apiKey: options.apiKey,
        projectId: options.projectId,
        query: `SELECT id, name, status, objective_type FROM pinterestads.campaigns LIMIT 1000`,
      }),
      runHogql({
        fetchFn: options.fetchFn,
        apiKey: options.apiKey,
        projectId: options.projectId,
        query: `SELECT date, campaign_id, impression_1, clickthrough_1, outbound_click_1, spend_in_micro_dollar, total_conversions FROM pinterestads.campaign_analytics WHERE date >= toDate(parseDateTimeBestEffort('${options.startIso}')) ORDER BY date DESC LIMIT 10000`,
      }),
    ]);

    const entities: PinterestEntityInput[] = campaignRes.results.flatMap(
      (row) => {
        const entityId = safeString(row[0]);
        const name = safeString(row[1]);
        if (entityId === null || name === null) return [];
        return [
          {
            entityType: "campaign" as const,
            entityId,
            name,
            status: safeString(row[2]) ?? "UNKNOWN",
            objectiveType: safeString(row[3]),
          },
        ];
      },
    );

    const dailyMetrics: PinterestDailyMetricInput[] =
      metricsRes.results.flatMap((row) => {
        const day = safeString(row[0])?.slice(0, 10) ?? null;
        const entityId = safeString(row[1]);
        if (
          day === null ||
          entityId === null ||
          !/^\d{4}-\d{2}-\d{2}$/u.test(day)
        ) {
          return [];
        }
        return [
          {
            day,
            entityType: "campaign" as const,
            entityId,
            impressions: safeInt(row[2]),
            clicks: safeInt(row[3]),
            outboundClicks: safeInt(row[4]),
            spendMicros: safeInt(row[5]),
            conversions: safeInt(row[6]),
          },
        ];
      });

    if (!options.dryRun && (entities.length > 0 || dailyMetrics.length > 0)) {
      const synced = await options.repo.upsertPinterestSync({
        entities,
        dailyMetrics,
      });
      return {
        pinterestEntitiesSynced: synced.entitiesUpserted,
        pinterestMetricsSynced: synced.metricsUpserted,
      };
    }
    return {
      pinterestEntitiesSynced: entities.length,
      pinterestMetricsSynced: dailyMetrics.length,
    };
  } catch (error) {
    console.warn(
      JSON.stringify({
        message: "posthog_import_pinterest_skipped",
        detail: error instanceof Error ? error.message : "unavailable",
      }),
    );
    return { pinterestEntitiesSynced: 0, pinterestMetricsSynced: 0 };
  }
}

export async function runPostHogImport(
  options: PostHogImportOptions,
): Promise<PostHogImportSummary> {
  const fetchFn = options.fetchFn ?? fetch;
  const projectId = options.projectId ?? DEFAULT_PROJECT_ID;
  const now = options.now ?? new Date();
  const startIso = new Date(
    now.getTime() - options.days * DAY_MS,
  ).toISOString();

  const eventStats = await importEventsPages({
    fetchFn,
    apiKey: options.apiKey,
    projectId,
    startIso,
    dryRun: options.dryRun,
    repo: options.repo,
    catalog: options.catalog,
    now,
  });

  const pinStats = await importPinterestWarehouse({
    fetchFn,
    apiKey: options.apiKey,
    projectId,
    startIso,
    dryRun: options.dryRun,
    repo: options.repo,
  });

  return {
    dryRun: options.dryRun,
    days: options.days,
    ...eventStats,
    ...pinStats,
  };
}

function parseCliArgs(argv: readonly string[]): {
  readonly days: number;
  readonly dryRun: boolean;
} {
  let days = 365;
  let dryRun = false;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--dry-run") {
      dryRun = true;
    } else if (arg === "--days" && argv[i + 1] !== undefined) {
      const parsed = Number.parseInt(argv[i + 1] ?? "", 10);
      if (Number.isFinite(parsed) && parsed > 0) {
        days = parsed;
      }
      i += 1;
    }
  }
  return { days, dryRun };
}

if (import.meta.main) {
  const apiKey = Bun.env["POSTHOG_PERSONAL_API_KEY"]?.trim();
  const databaseUrl = Bun.env["DATABASE_URL"]?.trim();
  if (apiKey === undefined || apiKey.length === 0) {
    throw new Error("POSTHOG_PERSONAL_API_KEY is required");
  }
  if (databaseUrl === undefined || databaseUrl.length === 0) {
    throw new Error("DATABASE_URL is required");
  }
  const { days, dryRun } = parseCliArgs(Bun.argv.slice(2));
  const catalog = await loadSitesCatalog(
    Bun.env["ANALYTICS_SITES_CONFIG_PATH"],
  );
  const handle = createDatabaseHandle(databaseUrl);
  const repo = createPrismaAnalyticsRepository(handle);
  try {
    const summary = await runPostHogImport({
      apiKey,
      days,
      dryRun,
      repo,
      catalog,
    });
    console.warn(
      JSON.stringify({ message: "posthog_import_completed", ...summary }),
    );
  } finally {
    await repo.close();
  }
}
