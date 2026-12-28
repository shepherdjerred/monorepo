import { z } from "zod";
import type { MediaActor } from "#application/auth.ts";
import { MINIMUM_PLAY_MS } from "#domain/household/playback.ts";
import { Prisma } from "#generated/prisma/client.ts";
import type { Database } from "#infrastructure/database.ts";
import { playbackScope } from "#infrastructure/playback/scope.ts";
import { snapshotHash } from "#shared/encoding/hash.ts";
import {
  PlaybackSessionViewSchema,
  type PlaybackQuery,
} from "#shared/household/playback.ts";
import type { HistoryAggregateStats } from "#shared/watch-history/contract.ts";

const PLAYBACK_STATS_CACHE_TTL_MS = 45_000;
const PLAYBACK_STATS_CACHE_MAX_ENTRIES = 256;

const AggregateStatsRowSchema = z.object({
  sessionPlays: z.int().nonnegative(),
  summaryPlays: z.int().nonnegative(),
  sessionEarliest: z.date().nullable(),
  summaryEarliest: z.date().nullable(),
  summaryUnique: z.int().nonnegative(),
  sessionOnlyUnique: z.int().nonnegative(),
});

type PlaybackStatisticsResult = {
  plays: number;
  watchedMs: number;
  completedPlays: number;
  topTitles: { label: string; plays: number; watchedMs: number }[];
  topUsers: { label: string; plays: number; watchedMs: number }[];
  topPlatforms: { label: string; plays: number; watchedMs: number }[];
  decisions: {
    decision: z.infer<typeof PlaybackSessionViewSchema.shape.decision>;
    plays: number;
  }[];
  minimumPlayMs: 120_000;
  completionPercent: 85;
} & HistoryAggregateStats;

type StatsCacheEntry = {
  value: PlaybackStatisticsResult;
  expiresAt: number;
  epoch: number;
};

let statsCacheEpoch = 0;
const statsCacheByDb = new WeakMap<Database, Map<string, StatsCacheEntry>>();

/** Invalidates cached playback statistics across all actors (called on collector progress and history imports). */
export function invalidatePlaybackStatisticsCache(): void {
  statsCacheEpoch += 1;
}

function getDbCache(db: Database): Map<string, StatsCacheEntry> {
  let cache = statsCacheByDb.get(db);
  if (cache === undefined) {
    cache = new Map();
    statsCacheByDb.set(db, cache);
  }
  return cache;
}

function statisticsCacheKey(
  serverMachineId: string,
  actor: MediaActor,
  query: PlaybackQuery,
): string {
  const permissionsHash = snapshotHash({
    role: actor.role,
    restricted: actor.restricted,
    canKeepPermanent: actor.canKeepPermanent ?? false,
  });
  return JSON.stringify([
    serverMachineId,
    actor.id,
    actor.version,
    permissionsHash,
    query.from ?? null,
    query.to ?? null,
    query.userId ?? null,
    query.search ?? null,
    query.source ?? null,
  ]);
}

function readCachedStatistics(
  db: Database,
  key: string,
  nowMs: number,
): PlaybackStatisticsResult | undefined {
  const cache = statsCacheByDb.get(db);
  const entry = cache?.get(key);
  if (entry === undefined) return undefined;
  if (entry.epoch !== statsCacheEpoch || entry.expiresAt <= nowMs) {
    cache?.delete(key);
    return undefined;
  }
  return structuredClone(entry.value);
}

function writeCachedStatistics(
  db: Database,
  key: string,
  value: PlaybackStatisticsResult,
  meta: { nowMs: number; epoch: number },
): void {
  if (meta.epoch !== statsCacheEpoch) return;
  const cache = getDbCache(db);
  if (cache.size >= PLAYBACK_STATS_CACHE_MAX_ENTRIES && !cache.has(key)) {
    for (const [k, entry] of cache) {
      if (entry.epoch !== statsCacheEpoch || entry.expiresAt <= meta.nowMs)
        cache.delete(k);
    }
    while (cache.size >= PLAYBACK_STATS_CACHE_MAX_ENTRIES) {
      const oldest = cache.keys().next().value;
      if (oldest === undefined) break;
      cache.delete(oldest);
    }
  }
  cache.set(key, {
    value: structuredClone(value),
    expiresAt: meta.nowMs + PLAYBACK_STATS_CACHE_TTL_MS,
    epoch: meta.epoch,
  });
}

function rank(
  label: string,
  row: { _count: number; _sum: { watchedMs: number | null } },
) {
  return { label, plays: row._count, watchedMs: row._sum.watchedMs ?? 0 };
}

export async function readPlaybackStatistics(
  db: Database,
  input: {
    actor: MediaActor;
    serverMachineId: string;
    query: PlaybackQuery;
    readNames: (
      rows: readonly { userId: string | null }[],
    ) => Promise<Map<string, string>>;
    now?: (() => Date) | undefined;
  },
): Promise<PlaybackStatisticsResult> {
  const { actor, serverMachineId, query, readNames } = input;
  const where = { serverMachineId, ...playbackScope(actor, query) };
  const nowMs = (input.now?.() ?? new Date()).getTime();
  const cacheKey = statisticsCacheKey(serverMachineId, actor, query);
  const cached = readCachedStatistics(db, cacheKey, nowMs);
  if (cached !== undefined) return cached;

  const epoch = statsCacheEpoch;
  const [total, titles, users, platforms, decisions, completed, aggregate] =
    await Promise.all([
      db.playbackSession.aggregate({
        where,
        _count: true,
        _sum: { watchedMs: true },
      }),
      db.playbackSession.groupBy({
        by: ["title"],
        where,
        _count: true,
        _sum: { watchedMs: true },
        orderBy: { _count: { id: "desc" } },
        take: 10,
      }),
      db.playbackSession.groupBy({
        by: ["userId"],
        where,
        _count: true,
        _sum: { watchedMs: true },
        orderBy: { _count: { id: "desc" } },
        take: 10,
      }),
      db.playbackSession.groupBy({
        by: ["platform"],
        where,
        _count: true,
        _sum: { watchedMs: true },
        orderBy: { _count: { id: "desc" } },
        take: 10,
      }),
      db.playbackSession.groupBy({ by: ["decision"], where, _count: true }),
      db.playbackSession.count({
        where: { ...where, reportingCompleted: true },
      }),
      readHistoryAggregateStats(db, actor, serverMachineId, query),
    ]);
  const names = await readNames(users);
  const result: PlaybackStatisticsResult = {
    plays: total._count,
    watchedMs: total._sum.watchedMs ?? 0,
    completedPlays: completed,
    topTitles: titles.map((row) => rank(row.title, row)),
    topUsers: users.map((row) =>
      rank(
        row.userId === null
          ? "Unmapped account"
          : (names.get(row.userId) ?? "Former account"),
        row,
      ),
    ),
    topPlatforms: platforms.map((row) => rank(row.platform, row)),
    decisions: decisions.map((row) => ({
      decision: PlaybackSessionViewSchema.shape.decision.parse(row.decision),
      plays: row._count,
    })),
    minimumPlayMs: 120_000 as const,
    completionPercent: 85 as const,
    ...aggregate,
  };
  writeCachedStatistics(db, cacheKey, result, { nowMs, epoch });
  return result;
}

function sessionFilterSql(
  serverMachineId: string,
  scopedUserId: string | undefined,
  query: PlaybackQuery,
): Prisma.Sql {
  const clauses: Prisma.Sql[] = [
    Prisma.sql`s."serverMachineId" = ${serverMachineId}`,
    Prisma.sql`s.state = 'stopped'`,
    Prisma.sql`s."watchedMs" >= ${MINIMUM_PLAY_MS}`,
  ];
  if (scopedUserId !== undefined)
    clauses.push(Prisma.sql`s."userId" = ${scopedUserId}`);
  if (query.from !== undefined)
    clauses.push(Prisma.sql`s."startedAt" >= ${new Date(query.from)}`);
  if (query.to !== undefined)
    clauses.push(Prisma.sql`s."startedAt" < ${new Date(query.to)}`);
  if (query.source !== undefined)
    clauses.push(Prisma.sql`s.source = ${query.source}`);
  if (query.search !== undefined && query.search !== "") {
    clauses.push(
      Prisma.sql`(strpos(lower(s.title), lower(${query.search})) > 0 OR COALESCE(strpos(lower(s."seriesTitle"), lower(${query.search})) > 0, false))`,
    );
  }
  return Prisma.join(clauses, " AND ");
}

function summaryFilterSql(
  scopedUserId: string | undefined,
  query: PlaybackQuery,
): Prisma.Sql {
  const clauses: Prisma.Sql[] = [];
  if (scopedUserId !== undefined)
    clauses.push(Prisma.sql`u."userId" = ${scopedUserId}`);
  if (query.search !== undefined && query.search !== "")
    clauses.push(
      Prisma.sql`strpos(lower(u.title), lower(${query.search})) > 0`,
    );
  return clauses.length === 0
    ? Prisma.sql`TRUE`
    : Prisma.join(clauses, " AND ");
}

function aggregateStatsSql(
  sessionWhereSql: Prisma.Sql,
  summaryWhereSql: Prisma.Sql,
): Prisma.Sql {
  return Prisma.sql`
    WITH filtered_sessions AS (
      SELECT
        s."startedAt",
        lower(btrim(COALESCE(s."seriesTitle", s.title))) AS title_name
      FROM "PlaybackSession" s
      WHERE ${sessionWhereSql}
    ),
    filtered_summaries AS (
      SELECT
        u.kind,
        u."tmdbId",
        u."watchCount",
        u."firstWatchedAt",
        lower(btrim(u.title)) AS title_name
      FROM "UserWatchSummary" u
      WHERE ${summaryWhereSql}
    )
    SELECT
      (SELECT COUNT(*)::int FROM filtered_sessions) AS "sessionPlays",
      (SELECT COALESCE(SUM("watchCount"), 0)::int FROM filtered_summaries) AS "summaryPlays",
      (SELECT MIN("startedAt") FROM filtered_sessions) AS "sessionEarliest",
      (SELECT MIN("firstWatchedAt") FROM filtered_summaries) AS "summaryEarliest",
      (SELECT COUNT(DISTINCT (kind, "tmdbId"))::int FROM filtered_summaries) AS "summaryUnique",
      (
        SELECT COUNT(DISTINCT fs.title_name)::int
        FROM filtered_sessions fs
        WHERE fs.title_name <> ''
          AND NOT EXISTS (
            SELECT 1 FROM filtered_summaries u WHERE u.title_name = fs.title_name
          )
      ) AS "sessionOnlyUnique"
  `;
}

/**
 * Computes accurate aggregate stats (`totalPlays`, `uniqueTitles`,
 * `earliestWatchedAt`) across timed `PlaybackSession` and retention-proof
 * `UserWatchSummary` via SQL `COUNT(DISTINCT ...)`.
 */
export async function readHistoryAggregateStats(
  db: Database,
  actor: MediaActor,
  serverMachineId: string,
  query: PlaybackQuery,
): Promise<HistoryAggregateStats> {
  // Validates actor permissions and date range consistently with session reads.
  playbackScope(actor, query);
  const scopedUserId = actor.role === "owner" ? query.userId : actor.id;
  const sessionWhereSql = sessionFilterSql(
    serverMachineId,
    scopedUserId,
    query,
  );
  const summaryWhereSql = summaryFilterSql(scopedUserId, query);

  const [row] = z
    .array(AggregateStatsRowSchema)
    .parse(
      await db.$queryRaw(aggregateStatsSql(sessionWhereSql, summaryWhereSql)),
    );

  if (row === undefined) {
    return { totalPlays: 0, uniqueTitles: 0, earliestWatchedAt: null };
  }
  const candidates = [row.sessionEarliest, row.summaryEarliest].flatMap((d) =>
    d === null ? [] : [d],
  );
  const earliest =
    candidates.length === 0
      ? null
      : candidates.reduce((min, cur) => (cur < min ? cur : min));

  return {
    totalPlays: Math.max(row.sessionPlays, row.summaryPlays),
    uniqueTitles: row.summaryUnique + row.sessionOnlyUnique,
    earliestWatchedAt: earliest?.toISOString() ?? null,
  };
}
