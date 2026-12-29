import { z } from "zod";
import type { MediaActor } from "#application/auth.ts";
import { Prisma } from "#generated/prisma/client.ts";
import type { Database } from "#infrastructure/database.ts";
import {
  WatchedCatalogResponseSchema,
  type WatchedCatalogItem,
  type WatchedCatalogQuery,
  type WatchedCatalogResponse,
  type WatchSummarySource,
} from "#shared/watch-history/contract.ts";

const WatchedSqlRowSchema = z.object({
  totalMovies: z.int().nonnegative(),
  totalSeries: z.int().nonnegative(),
  totalPlays: z.int().nonnegative(),
  earliestWatchedAt: z.date().nullable(),
  totalCount: z.int().nonnegative(),
  kind: z.enum(["movie", "series"]).nullable(),
  tmdbId: z.int().positive().nullable(),
  title: z.string().nullable(),
  year: z.int().nullable(),
  posterPath: z.string().nullable(),
  watchCount: z.int().positive().nullable(),
  episodesWatched: z.int().nonnegative().nullable(),
  firstWatchedAt: z.date().nullable(),
  lastWatchedAt: z.date().nullable(),
  source: z.string().nullable(),
  onDisk: z.boolean().nullable(),
  mediaId: z.string().nullable(),
});

function normalizeSource(source: string): WatchSummarySource {
  if (source === "tautulli" || source === "mixed") return source;
  return "plex";
}

function kindFilterSql(kind: WatchedCatalogQuery["kind"]): Prisma.Sql {
  if (kind === "all") return Prisma.sql`u.kind IN ('movie', 'series')`;
  return Prisma.sql`u.kind = ${kind}`;
}

function searchFilterSql(q: string | undefined): Prisma.Sql {
  const needle = q?.trim() ?? "";
  if (needle === "") return Prisma.sql`TRUE`;
  return Prisma.sql`strpos(lower(u.title), lower(${needle})) > 0`;
}

function onDiskFilterSql(onDisk: WatchedCatalogQuery["onDisk"]): Prisma.Sql {
  if (onDisk === "on_disk") return Prisma.sql`f."onDisk" = true`;
  if (onDisk === "off_disk") return Prisma.sql`f."onDisk" = false`;
  return Prisma.sql`TRUE`;
}

function watchedOrderSql(sort: WatchedCatalogQuery["sort"]): Prisma.Sql {
  switch (sort) {
    case "most_watched":
      return Prisma.sql`ORDER BY "watchCount" DESC, "lastWatchedAt" DESC, lower(title) ASC, title ASC, id ASC`;
    case "title":
      return Prisma.sql`ORDER BY lower(title) ASC, title ASC, "lastWatchedAt" DESC, id ASC`;
    case "year":
      return Prisma.sql`ORDER BY COALESCE(year, 0) DESC, lower(title) ASC, title ASC, id ASC`;
    case "recent":
      return Prisma.sql`ORDER BY "lastWatchedAt" DESC, lower(title) ASC, title ASC, id ASC`;
  }
}

function onDiskCaseSql(): Prisma.Sql {
  return Prisma.sql`
    CASE
      WHEN m.id IS NULL THEN false
      WHEN m.availability = 'available' THEN true
      WHEN m.kind = 'movie' THEN EXISTS (
        SELECT 1 FROM "AssetCoverage" ac
        JOIN "LibraryAsset" la ON la.id = ac."assetId"
        WHERE ac."mediaId" = m.id AND ac."current" = true AND la.owned = true
      )
      WHEN m.kind = 'series' THEN EXISTS (
        SELECT 1
        FROM "MediaItem" child
        LEFT JOIN "MediaItem" grandchild ON grandchild."parentId" = child.id
        WHERE child."parentId" = m.id
          AND (
            (child.kind = 'episode' AND (
              child.availability = 'available'
              OR EXISTS (
                SELECT 1 FROM "AssetCoverage" ac
                JOIN "LibraryAsset" la ON la.id = ac."assetId"
                WHERE ac."mediaId" = child.id AND ac."current" = true AND la.owned = true
              )
            ))
            OR (grandchild.id IS NOT NULL AND (
              grandchild.availability = 'available'
              OR EXISTS (
                SELECT 1 FROM "AssetCoverage" ac
                JOIN "LibraryAsset" la ON la.id = ac."assetId"
                WHERE ac."mediaId" = grandchild.id AND ac."current" = true AND la.owned = true
              )
            ))
          )
      )
      ELSE false
    END
  `;
}

function watchedCatalogSql(
  userId: string,
  query: WatchedCatalogQuery,
): Prisma.Sql {
  const orderSql = watchedOrderSql(query.sort);
  return Prisma.sql`
    WITH user_summaries AS (
      SELECT id, kind, "tmdbId", title, year, "posterPath",
             "watchCount", "episodesWatched", "firstWatchedAt", "lastWatchedAt", source
      FROM "UserWatchSummary"
      WHERE "userId" = ${userId}
    ),
    stats AS (
      SELECT
        COUNT(*) FILTER (WHERE kind = 'movie')::int AS "totalMovies",
        COUNT(*) FILTER (WHERE kind = 'series')::int AS "totalSeries",
        COALESCE(SUM("watchCount"), 0)::int AS "totalPlays",
        MIN("firstWatchedAt") AS "earliestWatchedAt"
      FROM user_summaries
    ),
    filtered AS (
      SELECT
        u.id, u.kind, u."tmdbId", u.title, u.year,
        COALESCE(u."posterPath", m."posterPath") AS "posterPath",
        u."watchCount", u."episodesWatched", u."firstWatchedAt", u."lastWatchedAt", u.source,
        ${onDiskCaseSql()} AS "onDisk",
        m.id AS "matchedMediaId"
      FROM user_summaries u
      LEFT JOIN "MediaItem" m
        ON m.kind::text = u.kind AND m."tmdbId" = u."tmdbId"
      WHERE ${kindFilterSql(query.kind)}
        AND ${searchFilterSql(query.q)}
    ),
    matched AS (
      SELECT f.*, COUNT(*) OVER ()::int AS "totalCount"
      FROM filtered f
      WHERE ${onDiskFilterSql(query.onDisk)}
    ),
    paged AS (
      SELECT *, ROW_NUMBER() OVER (${orderSql}) AS rn
      FROM matched
      ${orderSql}
      LIMIT ${query.limit}
      OFFSET ${query.offset}
    ),
    totals AS (
      SELECT
        s."totalMovies", s."totalSeries", s."totalPlays", s."earliestWatchedAt",
        COALESCE((SELECT MAX("totalCount") FROM matched), 0)::int AS "totalCount"
      FROM stats s
    )
    SELECT
      t."totalMovies", t."totalSeries", t."totalPlays", t."earliestWatchedAt", t."totalCount",
      p.kind, p."tmdbId", p.title, p.year, p."posterPath",
      p."watchCount", p."episodesWatched", p."firstWatchedAt", p."lastWatchedAt", p.source,
      p."onDisk",
      CASE WHEN p."onDisk" THEN p."matchedMediaId" ELSE NULL END AS "mediaId"
    FROM totals t
    LEFT JOIN paged p ON TRUE
    ORDER BY p.rn ASC NULLS LAST
  `;
}

function toWatchedItem(
  row: z.infer<typeof WatchedSqlRowSchema>,
): WatchedCatalogItem | null {
  if (
    row.kind === null ||
    row.tmdbId === null ||
    row.title === null ||
    row.watchCount === null ||
    row.episodesWatched === null ||
    row.firstWatchedAt === null ||
    row.lastWatchedAt === null ||
    row.source === null ||
    row.onDisk === null
  ) {
    return null;
  }
  return {
    kind: row.kind,
    tmdbId: row.tmdbId,
    title: row.title,
    year: row.year,
    posterPath: row.posterPath,
    watchCount: row.watchCount,
    episodesWatched: row.episodesWatched,
    firstWatchedAt: row.firstWatchedAt.toISOString(),
    lastWatchedAt: row.lastWatchedAt.toISOString(),
    source: normalizeSource(row.source),
    onDisk: row.onDisk,
    mediaId: row.mediaId,
  };
}

/**
 * Lists the authenticated user's retention-proof `UserWatchSummary` catalog,
 * LEFT-JOINed with current `MediaItem` + owned `LibraryAsset` with filtering,
 * sorting, and pagination pushed into PostgreSQL.
 */
export async function listWatchedCatalog(
  db: Database,
  actor: MediaActor,
  query: WatchedCatalogQuery,
): Promise<WatchedCatalogResponse> {
  const rawRows = z
    .array(WatchedSqlRowSchema)
    .parse(await db.$queryRaw(watchedCatalogSql(actor.id, query)));

  const first = rawRows[0];
  const items = rawRows.flatMap((row) => {
    const item = toWatchedItem(row);
    return item === null ? [] : [item];
  });
  const totalCount = first?.totalCount ?? 0;

  return WatchedCatalogResponseSchema.parse({
    items,
    totalCount,
    hasMore: query.offset + items.length < totalCount,
    stats: {
      totalMovies: first?.totalMovies ?? 0,
      totalSeries: first?.totalSeries ?? 0,
      totalPlays: first?.totalPlays ?? 0,
      earliestWatchedAt: first?.earliestWatchedAt?.toISOString() ?? null,
    },
  });
}
