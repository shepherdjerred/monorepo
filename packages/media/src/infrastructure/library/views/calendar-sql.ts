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

function propagatedSeriesCteSql(): Prisma.Sql {
  return Prisma.sql`
    propagated_series AS MATERIALIZED (
      WITH series_descendants AS (
        SELECT s.id AS series_id, s.id AS desc_id, s.kind AS desc_kind
        FROM "MediaItem" s
        WHERE s.kind = 'series'
        UNION ALL
        SELECT s.id AS series_id, sn.id AS desc_id, sn.kind AS desc_kind
        FROM "MediaItem" s
        JOIN "MediaItem" sn ON sn."parentId" = s.id
        WHERE s.kind = 'series'
        UNION ALL
        SELECT s.id AS series_id, ep.id AS desc_id, ep.kind AS desc_kind
        FROM "MediaItem" s
        JOIN "MediaItem" sn ON sn."parentId" = s.id
        JOIN "MediaItem" ep ON ep."parentId" = sn.id
        WHERE s.kind = 'series'
      ),
      series_intent_flags AS (
        SELECT
          d.series_id,
          BOOL_OR(d.desc_kind = 'series' AND mi.monitoring = false AND mi."libraryMonitoring" = false AND mi."libraryKeep" = false) AS root_suppressed,
          BOOL_OR(d.desc_kind <> 'series' AND (mi."libraryKeep" = true OR mi."libraryMonitoring" = true)) AS has_kept_or_monitored_child,
          BOOL_OR(mi.monitoring = true OR mi."libraryMonitoring" = true OR mi."libraryKeep" = true) AS has_any_interest
        FROM series_descendants d
        JOIN "MediaIntent" mi ON mi."mediaId" = d.desc_id AND mi.edition = 'default'
        GROUP BY d.series_id
      ),
      series_owned_episodes AS (
        SELECT DISTINCT d.series_id
        FROM series_descendants d
        JOIN "AssetCoverage" ac ON ac."mediaId" = d.desc_id AND ac.edition = 'default' AND ac."current" = true
        JOIN "LibraryAsset" la ON la.id = ac."assetId" AND la.owned = true AND la.state = 'published'
        WHERE d.desc_kind = 'episode'
      )
      SELECT f.series_id
      FROM series_intent_flags f
      LEFT JOIN series_owned_episodes o ON o.series_id = f.series_id
      WHERE NOT COALESCE(f.root_suppressed, false)
        AND (
          COALESCE(f.has_kept_or_monitored_child, false)
          OR (o.series_id IS NOT NULL AND COALESCE(f.has_any_interest, false))
        )
    )
  `;
}

function seriesPropagationWhereSql(): Prisma.Sql {
  const seriesRoot = Prisma.sql`CASE WHEN p1.kind = 'series' THEN p1.id ELSE p2.id END`;
  return Prisma.sql`
    (
      m.kind = 'episode'
      AND (${seriesRoot}) IN (SELECT series_id FROM propagated_series)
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
  const includeOwned = query.includeOwned || query.status === "available";
  const rangeFilter =
    query.from !== undefined && query.to !== undefined
      ? Prisma.sql`c.date >= ${query.from} AND c.date <= ${query.to}`
      : Prisma.sql`TRUE`;

  return Prisma.sql`
    WITH ${propagatedSeriesCteSql()},
    base_rows AS (
      SELECT
        r.id, r."mediaId" AS media_id, r.kind, r.date,
        m.kind::text AS media_kind, m.year, m.availability::text AS availability,
        m."seasonNumber" AS season_number,
        CASE WHEN p1.kind = 'season' THEN p1."seasonNumber" ELSE NULL END AS parent_season_number,
        m."episodeNumber" AS episode_number,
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
          AND (${includeOwned}::boolean OR NOT c.is_owned)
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
          AND (
            b.media_kind <> 'episode'
            OR (
              COALESCE(b.series_status, 'unknown') NOT IN ('ended', 'cancelled')
              AND COALESCE(b.season_number, b.parent_season_number, -1) <> 0
            )
          )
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
