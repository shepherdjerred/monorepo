import { Prisma } from "#generated/prisma/client.ts";
import { MAX_MOVIE_RERELEASE_YEAR_OFFSET } from "#domain/calendar/release-dates.ts";
import type { CalendarQuery } from "#shared/household/calendar.ts";

export type CalendarSqlContext = {
  actorId: string;
  owner: boolean;
  permittedMediaKinds: readonly string[];
  permittedSectionIds: readonly string[];
  defaultMovieSection: string | null;
  defaultSeriesSection: string | null;
  query: CalendarQuery;
  today: string;
};

function kindWhereSql(kind: CalendarQuery["kind"]): Prisma.Sql {
  switch (kind) {
    case "all":
      return Prisma.sql`TRUE`;
    case "movie":
      return Prisma.sql`r.kind IN ('theatrical', 'digital', 'physical')`;
    case "series":
    case "episode":
      return Prisma.sql`r.kind = 'episode'`;
    case "theatrical":
    case "digital":
    case "physical":
      return Prisma.sql`r.kind = ${kind}`;
  }
}

function statusWhereSql(
  alias: "b" | "c",
  status: CalendarQuery["status"],
): Prisma.Sql {
  if (status === "all") return Prisma.sql`TRUE`;
  const col =
    alias === "b" ? Prisma.sql`b.availability` : Prisma.sql`c.availability`;
  return status === "available"
    ? Prisma.sql`${col} = 'available'`
    : Prisma.sql`${col} <> 'available'`;
}

function seriesPropagationWhereSql(): Prisma.Sql {
  const seriesRoot = Prisma.sql`CASE WHEN p1.kind = 'series' THEN p1.id ELSE p2.id END`;
  const sameSeries = Prisma.sql`(sib."parentId" = (${seriesRoot}) OR sib_p."parentId" = (${seriesRoot}))`;
  return Prisma.sql`
    (
      m.kind = 'episode'
      AND (${seriesRoot}) IS NOT NULL
      AND NOT EXISTS (
        SELECT 1 FROM "MediaIntent" ri
        WHERE ri."mediaId" = (${seriesRoot})
          AND ri.edition = 'default'
          AND ri.monitoring = false AND ri."libraryMonitoring" = false AND ri."libraryKeep" = false
      )
      AND (
        EXISTS (
          SELECT 1 FROM "MediaItem" sib
          LEFT JOIN "MediaItem" sib_p ON sib_p.id = sib."parentId"
          JOIN "MediaIntent" smi ON smi."mediaId" = sib.id AND smi.edition = 'default'
          WHERE ${sameSeries} AND (smi."libraryKeep" = true OR smi."libraryMonitoring" = true)
        )
        OR (
          EXISTS (
            SELECT 1 FROM "MediaItem" sib
            LEFT JOIN "MediaItem" sib_p ON sib_p.id = sib."parentId"
            JOIN "AssetCoverage" sac ON sac."mediaId" = sib.id AND sac.edition = 'default' AND sac."current" = true
            JOIN "LibraryAsset" sla ON sla.id = sac."assetId" AND sla.owned = true AND sla.state = 'published'
            WHERE sib.kind = 'episode' AND ${sameSeries}
          )
          AND (
            EXISTS (
              SELECT 1 FROM "MediaIntent" ri
              WHERE ri."mediaId" = (${seriesRoot}) AND ri.edition = 'default'
                AND (ri.monitoring = true OR ri."libraryMonitoring" = true OR ri."libraryKeep" = true)
            )
            OR EXISTS (
              SELECT 1 FROM "MediaItem" sib
              LEFT JOIN "MediaItem" sib_p ON sib_p.id = sib."parentId"
              JOIN "MediaIntent" smi ON smi."mediaId" = sib.id AND smi.edition = 'default'
              WHERE ${sameSeries} AND (smi.monitoring = true OR smi."libraryKeep" = true)
            )
          )
        )
      )
    )
  `;
}

function scopeWhereSql(context: CalendarSqlContext): Prisma.Sql {
  const { actorId, owner, query } = context;
  const ancestry = Prisma.sql`IN (m.id, COALESCE(p1.id, ''), COALESCE(p2.id, ''))`;
  if (query.scope === "mine") {
    return Prisma.sql`
      EXISTS (
        SELECT 1 FROM "MediaRequest" req
        WHERE req."mediaId" ${ancestry}
          AND req.active = true AND req.excluded = false
          AND req."interestState" = 'following' AND req."userId" = ${actorId}
      )
    `;
  }
  return Prisma.sql`
    (
      EXISTS (
        SELECT 1 FROM "MediaRequest" req
        WHERE req."mediaId" ${ancestry}
          AND req.active = true AND req.excluded = false
          AND (
            req."keepingPolicy" = 'keep'
            OR (req."interestState" = 'following' AND (${owner}::boolean OR req."userId" = ${actorId}))
          )
      )
      OR EXISTS (
        SELECT 1 FROM "MediaIntent" mi
        WHERE mi."mediaId" ${ancestry}
          AND mi.edition = 'default'
          AND (mi."libraryKeep" = true OR mi."libraryMonitoring" = true)
      )
      OR ${seriesPropagationWhereSql()}
    )
  `;
}

/** Build the CTEs for visibility, canonicalization, binge slots, and TBA slots. */
export function buildCalendarCtesSql(context: CalendarSqlContext): Prisma.Sql {
  const { query, today } = context;
  const currentYear = Number(today.slice(0, 4));
  const kindsArray = Prisma.sql`ARRAY[${Prisma.join([...context.permittedMediaKinds])}]::text[]`;
  const sectionsArray = Prisma.sql`ARRAY[${Prisma.join([...context.permittedSectionIds])}]::text[]`;
  const rangeFilter =
    query.from !== undefined && query.to !== undefined
      ? Prisma.sql`c.date >= ${query.from} AND c.date <= ${query.to}`
      : Prisma.sql`TRUE`;

  return Prisma.sql`
    WITH base_rows AS (
      SELECT
        r.id, r."mediaId" AS media_id, r.kind, r.date,
        m.kind::text AS media_kind, m.year, m.availability::text AS availability,
        m."seasonNumber" AS season_number, m."episodeNumber" AS episode_number,
        CASE WHEN m.kind = 'movie' THEN m.id WHEN p1.kind = 'series' THEN p1.id ELSE p2.id END AS root_id,
        CASE WHEN m.kind = 'movie' THEN NULL WHEN p1.kind = 'series' THEN p1."seriesStatus" ELSE p2."seriesStatus" END AS series_status,
        (
          m.availability = 'available'
          OR EXISTS (
            SELECT 1 FROM "AssetCoverage" ac
            JOIN "LibraryAsset" la ON la.id = ac."assetId"
            WHERE ac."mediaId" = m.id AND ac.edition = 'default'
              AND ac."current" = true AND la.owned = true AND la.state = 'published'
          )
        ) AS is_owned
      FROM "MediaReleaseDate" r
      JOIN "MediaItem" m ON m.id = r."mediaId"
      LEFT JOIN "MediaItem" p1 ON p1.id = m."parentId"
      LEFT JOIN "MediaItem" p2 ON p2.id = p1."parentId"
      WHERE (CASE WHEN m.kind = 'movie' THEN 'movie' ELSE 'series' END) = ANY(${kindsArray})
        AND COALESCE(
          m."externalIds"->>'plexSectionId',
          p1."externalIds"->>'plexSectionId',
          p2."externalIds"->>'plexSectionId',
          CASE WHEN m.kind = 'movie' THEN ${context.defaultMovieSection} ELSE ${context.defaultSeriesSection} END
        ) = ANY(${sectionsArray})
        AND ${kindWhereSql(query.kind)}
        AND ${scopeWhereSql(context)}
    ),
    canonical_dated AS (
      SELECT b.*, ROW_NUMBER() OVER (PARTITION BY b.media_id, b.kind ORDER BY b.date ASC, b.id ASC) AS kind_rank
      FROM base_rows b
      WHERE b.date IS NOT NULL
        AND NOT (
          b.media_kind = 'movie' AND b.year IS NOT NULL
          AND CAST(LEFT(b.date, 4) AS int) > b.year + ${MAX_MOVIE_RERELEASE_YEAR_OFFSET}
        )
    ),
    dated_slots AS (
      SELECT
        CASE WHEN COUNT(*) >= 2 THEN grouped.group_key ELSE MIN(grouped.id) END AS "slotId",
        grouped.date AS "slotDate",
        array_agg(grouped.id ORDER BY grouped.episode_number ASC NULLS LAST, grouped.id ASC) AS "rowIds"
      FROM (
        SELECT
          c.id, c.date, c.episode_number,
          CASE
            WHEN c.kind = 'episode' AND c.root_id IS NOT NULL
              AND c.season_number IS NOT NULL AND c.episode_number IS NOT NULL
            THEN 'binge:' || c.root_id || ':s' || c.season_number::text || ':' || c.date
            ELSE 'single:' || c.id
          END AS group_key
        FROM canonical_dated c
        WHERE c.kind_rank = 1
          AND ${rangeFilter}
          AND (${query.includeOwned}::boolean OR NOT c.is_owned)
          AND ${statusWhereSql("c", query.status)}
      ) grouped
      GROUP BY grouped.group_key, grouped.date
    ),
    tba_slots AS (
      SELECT t.id AS "slotId", NULL::text AS "slotDate", ARRAY[t.id] AS "rowIds"
      FROM (
        SELECT b.id, ROW_NUMBER() OVER (PARTITION BY b.media_id ORDER BY b.id ASC) AS media_rank
        FROM base_rows b
        WHERE b.date IS NULL
          AND NOT b.is_owned
          AND ${statusWhereSql("b", query.status)}
          AND (b.year IS NULL OR b.year >= ${currentYear})
          AND (b.media_kind <> 'episode' OR COALESCE(b.series_status, 'unknown') NOT IN ('ended', 'cancelled'))
          AND NOT EXISTS (
            SELECT 1 FROM "MediaReleaseDate" known
            WHERE known."mediaId" = b.media_id AND known.date IS NOT NULL
              AND (
                known.date < ${today}
                OR (
                  b.media_kind = 'movie'
                  AND (b.year IS NULL OR CAST(LEFT(known.date, 4) AS int) <= b.year + ${MAX_MOVIE_RERELEASE_YEAR_OFFSET})
                )
              )
          )
      ) t
      WHERE t.media_rank = 1
    )
  `;
}
