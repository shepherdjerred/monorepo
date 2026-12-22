import type { MediaActor } from "#application/auth.ts";
import type { Prisma } from "#generated/prisma/client.ts";
import type { Database } from "#infrastructure/database.ts";
import { playbackScope } from "#infrastructure/playback/scope.ts";
import {
  PlaybackSessionViewSchema,
  type PlaybackQuery,
} from "#shared/household/playback.ts";
import type { HistoryAggregateStats } from "#shared/watch-history/contract.ts";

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
  },
) {
  const { actor, serverMachineId, query, readNames } = input;
  const where = { serverMachineId, ...playbackScope(actor, query) };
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
  return {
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
}

/**
 * Computes accurate aggregate stats (`totalPlays`, `uniqueTitles`,
 * `earliestWatchedAt`) across timed `PlaybackSession`, `PlexHistoricalView`,
 * and retention-proof `UserWatchSummary`.
 */
export async function readHistoryAggregateStats(
  db: Database,
  actor: MediaActor,
  serverMachineId: string,
  query: PlaybackQuery,
): Promise<HistoryAggregateStats> {
  const sessionWhere = {
    serverMachineId,
    ...playbackScope(actor, query),
  };
  const scopedUserId = actor.role === "owner" ? query.userId : actor.id;
  const summaryWhere: Prisma.UserWatchSummaryWhereInput = {
    ...(scopedUserId === undefined ? {} : { userId: scopedUserId }),
    ...(query.search !== undefined && query.search !== ""
      ? { title: { contains: query.search, mode: "insensitive" } }
      : {}),
  };

  const [sessionAgg, sessionTitles, summaryAgg, summaryTitles] =
    await Promise.all([
      db.playbackSession.aggregate({
        where: sessionWhere,
        _count: true,
        _min: { startedAt: true },
      }),
      db.playbackSession.findMany({
        where: sessionWhere,
        distinct: ["title", "seriesTitle"],
        select: { title: true, seriesTitle: true },
        take: 10_000,
      }),
      db.userWatchSummary.aggregate({
        where: summaryWhere,
        _sum: { watchCount: true },
        _min: { firstWatchedAt: true },
      }),
      db.userWatchSummary.findMany({
        where: summaryWhere,
        distinct: ["kind", "tmdbId"],
        select: { kind: true, tmdbId: true, title: true },
        take: 10_000,
      }),
    ]);

  const summaryPlays = summaryAgg._sum.watchCount ?? 0;
  const totalPlays = Math.max(sessionAgg._count, summaryPlays);

  const uniqueTitleKeys = new Set<string>();
  for (const row of summaryTitles) {
    uniqueTitleKeys.add(`${row.kind}:${String(row.tmdbId)}`);
  }
  const summaryTitleNames = new Set(
    summaryTitles.map((row) => row.title.trim().toLowerCase()),
  );
  for (const row of sessionTitles) {
    const name = (row.seriesTitle ?? row.title).trim().toLowerCase();
    if (name !== "" && !summaryTitleNames.has(name)) {
      uniqueTitleKeys.add(`title:${name}`);
    }
  }

  const candidates = [
    sessionAgg._min.startedAt,
    summaryAgg._min.firstWatchedAt,
  ].flatMap((d) => (d === null ? [] : [d]));
  const earliest =
    candidates.length === 0
      ? null
      : candidates.reduce((min, cur) => (cur < min ? cur : min));

  return {
    totalPlays,
    uniqueTitles: uniqueTitleKeys.size,
    earliestWatchedAt: earliest?.toISOString() ?? null,
  };
}
