import type { Pool } from "pg";
import { toNumber } from "./prisma-sql-helpers.ts";
import { queryStormVoiceChat, toVoiceChatStats } from "./prisma-storm-voice.ts";
import type {
  StormLandingDay,
  StormProductStats,
} from "#infrastructure/repository.ts";
import { STORM_OWNER_DISTINCT_ID_SQL } from "#infrastructure/storm-exclusions.ts";
import { STORM_LANDING_ROUTES } from "#infrastructure/storm-landing.ts";
import { DAY_MS } from "#infrastructure/time-helpers.ts";

type DiscordInviteRow = {
  surface: string;
  category: string;
  code: string;
  total_uses: string;
  period_joins: string;
};

type DiscordClickRow = {
  surface: string;
  code: string | null;
  web_clicks: string;
};

function mergeDiscordInvites(
  inviteRows: readonly DiscordInviteRow[],
  clickRows: readonly DiscordClickRow[],
): StormProductStats["discordInvites"] {
  const inviteMap = new Map<
    string,
    {
      surface: string;
      category: string;
      code: string;
      totalUses: number;
      periodJoins: number;
      webClicks: number;
    }
  >();
  for (const row of inviteRows) {
    inviteMap.set(row.surface, {
      surface: row.surface,
      category: row.category,
      code: row.code,
      totalUses: toNumber(row.total_uses),
      periodJoins: toNumber(row.period_joins),
      webClicks: 0,
    });
  }
  for (const row of clickRows) {
    const existing = inviteMap.get(row.surface);
    const clicks = toNumber(row.web_clicks);
    if (existing === undefined) {
      inviteMap.set(row.surface, {
        surface: row.surface,
        category: "web",
        code: row.code ?? "",
        totalUses: 0,
        periodJoins: 0,
        webClicks: clicks,
      });
    } else {
      existing.webClicks += clicks;
    }
  }
  return [...inviteMap.values()].sort(
    (a, b) =>
      b.periodJoins - a.periodJoins ||
      b.totalUses - a.totalUses ||
      b.webClicks - a.webClicks ||
      a.surface.localeCompare(b.surface),
  );
}

export async function prismaGetStormProductStats(
  pool: Pool,
  days: number,
  stage: string,
  now = new Date(),
): Promise<StormProductStats> {
  const start = new Date(now.getTime() - days * DAY_MS);
  const stormWhere = `
    "occurred_at" >= $1 AND "occurred_at" <= $2
    AND "source" = 'minecraft'
    AND "site_key" = 'ts-mc'
    AND "stage" = $3
    AND "event" IN (
      'storm_session_started',
      'storm_playtime_recorded',
      'storm_feature_interacted',
      'storm_session_ended'
    ) AND ${STORM_OWNER_DISTINCT_ID_SQL}`;

  const [
    activeRes,
    newRetRes,
    playtimeRes,
    modesRes,
    sessionsRes,
    firstSessionsRes,
    featuresRes,
    voiceRow,
    discordInvitesRes,
    discordClicksRes,
  ] = await Promise.all([
    pool.query<{
      window_players: string;
      daily_players: string;
      weekly_players: string;
      monthly_players: string;
    }>(
      `SELECT
         COUNT(DISTINCT "distinct_id") AS window_players,
         COUNT(DISTINCT CASE WHEN "occurred_at" >= $2::timestamptz - INTERVAL '1 day' THEN "distinct_id" END) AS daily_players,
         COUNT(DISTINCT CASE WHEN "occurred_at" >= $2::timestamptz - INTERVAL '7 days' THEN "distinct_id" END) AS weekly_players,
         COUNT(DISTINCT CASE WHEN "occurred_at" >= $2::timestamptz - INTERVAL '30 days' THEN "distinct_id" END) AS monthly_players
       FROM "resolved_events"
       WHERE ${stormWhere}`,
      [start, now, stage],
    ),
    pool.query<{ day: string; new_players: string; returning_players: string }>(
      `WITH ev AS (
         SELECT
           "distinct_id",
           ("occurred_at" AT TIME ZONE 'America/Los_Angeles')::date AS day,
           CASE
             WHEN NULLIF("properties"->>'first_seen_at', '') IS NOT NULL
             THEN ((("properties"->>'first_seen_at')::timestamptz) AT TIME ZONE 'America/Los_Angeles')::date
             ELSE NULL
           END AS first_day
         FROM "resolved_events"
         WHERE ${stormWhere}
       )
       SELECT
         to_char(day, 'YYYY-MM-DD') AS day,
         COUNT(DISTINCT CASE WHEN first_day = day THEN "distinct_id" END) AS new_players,
         COUNT(DISTINCT CASE WHEN first_day < day THEN "distinct_id" END) AS returning_players
       FROM ev
       GROUP BY day
       ORDER BY day ASC`,
      [start, now, stage],
    ),
    pool.query<{
      day: string;
      connected_hours: number | null;
      active_hours: number | null;
    }>(
      `SELECT
         to_char(("occurred_at" AT TIME ZONE 'America/Los_Angeles')::date, 'YYYY-MM-DD') AS day,
         SUM(COALESCE(NULLIF("properties"->>'connected_ms', '')::double precision, 0)) / 3600000.0 AS connected_hours,
         SUM(COALESCE(NULLIF("properties"->>'active_ms', '')::double precision, 0)) / 3600000.0 AS active_hours
       FROM "resolved_events"
       WHERE ${stormWhere} AND "event" = 'storm_playtime_recorded'
       GROUP BY day
       ORDER BY day ASC`,
      [start, now, stage],
    ),
    pool.query<{
      mode: string;
      connected_hours: number | null;
      active_hours: number | null;
      unique_players: string;
    }>(
      `SELECT
         COALESCE("properties"->>'mode', 'unknown') AS mode,
         SUM(COALESCE(NULLIF("properties"->>'connected_ms', '')::double precision, 0)) / 3600000.0 AS connected_hours,
         SUM(COALESCE(NULLIF("properties"->>'active_ms', '')::double precision, 0)) / 3600000.0 AS active_hours,
         COUNT(DISTINCT "distinct_id") AS unique_players
       FROM "resolved_events"
       WHERE ${stormWhere} AND "event" = 'storm_playtime_recorded'
       GROUP BY mode
       ORDER BY connected_hours DESC`,
      [start, now, stage],
    ),
    pool.query<{
      sessions: string;
      mean_connected_minutes: number | null;
      mean_active_minutes: number | null;
    }>(
      `SELECT
         COUNT(*) AS sessions,
         AVG(COALESCE(NULLIF("properties"->>'connected_ms', '')::double precision, 0)) / 60000.0 AS mean_connected_minutes,
         AVG(COALESCE(NULLIF("properties"->>'active_ms', '')::double precision, 0)) / 60000.0 AS mean_active_minutes
       FROM "resolved_events"
       WHERE ${stormWhere} AND "event" = 'storm_session_ended'`,
      [start, now, stage],
    ),
    pool.query<{
      completed_first_sessions: string;
      mean_active_minutes: number | null;
      reached_ten_active_minutes: string;
    }>(
      `WITH measured AS (
         SELECT "distinct_id", "session_id", "event", "occurred_at", "properties"
         FROM "resolved_events"
         WHERE ${stormWhere}
       ),
       first_sessions AS (
         SELECT DISTINCT ON ("distinct_id")
           "distinct_id",
           "session_id" AS first_session_id
         FROM measured
         WHERE "event" = 'storm_session_started'
           AND "session_id" IS NOT NULL
           AND NULLIF("properties"->>'first_seen_at', '') IS NOT NULL
           AND ("occurred_at" AT TIME ZONE 'America/Los_Angeles')::date =
               ((("properties"->>'first_seen_at')::timestamptz) AT TIME ZONE 'America/Los_Angeles')::date
         ORDER BY "distinct_id", "occurred_at" ASC
       )
       SELECT
         COUNT(*) AS completed_first_sessions,
         AVG(COALESCE(NULLIF(m."properties"->>'active_ms', '')::double precision, 0)) / 60000.0 AS mean_active_minutes,
         COUNT(*) FILTER (WHERE COALESCE(NULLIF(m."properties"->>'active_ms', '')::double precision, 0) >= 600000) AS reached_ten_active_minutes
       FROM measured m
       INNER JOIN first_sessions fs
         ON m."distinct_id" = fs."distinct_id"
         AND m."session_id" = fs.first_session_id
       WHERE m."event" = 'storm_session_ended'`,
      [start, now, stage],
    ),
    pool.query<{
      feature: string;
      action: string;
      interactions: string;
      unique_players: string;
    }>(
      `SELECT
         COALESCE("properties"->>'feature', 'unknown') AS feature,
         COALESCE("properties"->>'action', 'unknown') AS action,
         COUNT(*) AS interactions,
         COUNT(DISTINCT "distinct_id") AS unique_players
       FROM "resolved_events"
       WHERE ${stormWhere} AND "event" = 'storm_feature_interacted'
       GROUP BY feature, action
       ORDER BY unique_players DESC, interactions DESC`,
      [start, now, stage],
    ),
    queryStormVoiceChat(pool, start, now, stage),
    pool.query<{
      surface: string;
      category: string;
      code: string;
      total_uses: string;
      period_joins: string;
    }>(
      `SELECT
         COALESCE(NULLIF("properties"->>'surface', ''), 'untracked') AS surface,
         COALESCE(NULLIF("properties"->>'category', ''), 'external') AS category,
         COALESCE(NULLIF("properties"->>'code', ''), 'unknown') AS code,
         MAX(COALESCE(NULLIF("properties"->>'uses', '')::integer, 0)) AS total_uses,
         GREATEST(
           0,
           MAX(COALESCE(NULLIF("properties"->>'uses', '')::integer, 0)) -
           MIN(COALESCE(NULLIF("properties"->>'uses', '')::integer, 0))
         ) AS period_joins
       FROM "resolved_events"
       WHERE "occurred_at" >= $1 AND "occurred_at" <= $2
         AND "site_key" = 'ts-mc'
         AND "source" = 'discord'
         AND "stage" = $3
         AND "event" = 'storm_discord_invite_snapshot'
       GROUP BY surface, category, code`,
      [start, now, stage],
    ),
    pool.query<{
      surface: string;
      code: string | null;
      web_clicks: string;
    }>(
      `SELECT
         COALESCE(
           NULLIF("properties"->>'surface', ''),
           NULLIF("properties"->>'placement', ''),
           'unknown'
         ) AS surface,
         NULLIF("properties"->>'code', '') AS code,
         COUNT(*) AS web_clicks
       FROM "resolved_events"
       WHERE "occurred_at" >= $1 AND "occurred_at" <= $2
         AND "site_key" IN ('ts-mc', 'landing-pages', 'ts-mc-docs')
         AND "stage" = $3
         AND "event" = 'storm_discord_clicked'
       GROUP BY surface, code`,
      [start, now, stage],
    ),
  ]);

  const discordInvites = mergeDiscordInvites(
    discordInvitesRes.rows,
    discordClicksRes.rows,
  );

  const activeRow = activeRes.rows[0];
  const sessRow = sessionsRes.rows[0];
  const firstRow = firstSessionsRes.rows[0];
  const windowActivePlayers = toNumber(activeRow?.window_players);
  return {
    activePlayers: {
      dailyPlayers: toNumber(activeRow?.daily_players),
      weeklyPlayers: toNumber(activeRow?.weekly_players),
      monthlyPlayers: toNumber(activeRow?.monthly_players),
    },
    dailyNewReturning: newRetRes.rows.map((r) => ({
      day: r.day,
      newPlayers: toNumber(r.new_players),
      returningPlayers: toNumber(r.returning_players),
    })),
    dailyPlaytime: playtimeRes.rows.map((r) => ({
      day: r.day,
      connectedHours: toNumber(r.connected_hours),
      activeHours: toNumber(r.active_hours),
    })),
    playtimeByMode: modesRes.rows.map((r) => ({
      mode: r.mode,
      connectedHours: toNumber(r.connected_hours),
      activeHours: toNumber(r.active_hours),
      uniquePlayers: toNumber(r.unique_players),
    })),
    completedSessions: {
      sessions: toNumber(sessRow?.sessions),
      meanConnectedMinutes: toNumber(sessRow?.mean_connected_minutes),
      meanActiveMinutes: toNumber(sessRow?.mean_active_minutes),
    },
    firstSessions: {
      completedFirstSessions: toNumber(firstRow?.completed_first_sessions),
      meanActiveMinutes: toNumber(firstRow?.mean_active_minutes),
      reachedTenActiveMinutes: toNumber(firstRow?.reached_ten_active_minutes),
    },
    features: featuresRes.rows.map((r) => ({
      feature: r.feature,
      action: r.action,
      interactions: toNumber(r.interactions),
      uniquePlayers: toNumber(r.unique_players),
    })),
    voiceChat: toVoiceChatStats(voiceRow, windowActivePlayers),
    discordInvites,
  };
}

/** Public, fixed totals. Never select event payloads or join identities. */
export async function prismaStormLandingDays(
  pool: Pool,
  now: Date,
): Promise<readonly StormLandingDay[]> {
  const result = await pool.query<StormLandingDay>(
    `SELECT to_char(occurred_at AT TIME ZONE 'America/Los_Angeles', 'YYYY-MM-DD') AS day,
       COUNT(*) FILTER (WHERE event = '$pageview')::integer AS visits,
       COUNT(*) FILTER (WHERE event = 'storm_server_address_copied')::integer AS copies
     FROM events
     WHERE occurred_at >= (date_trunc('day', $1::timestamptz AT TIME ZONE 'America/Los_Angeles') - interval '89 days') AT TIME ZONE 'America/Los_Angeles'
       AND occurred_at <= $1 AND stage = 'prod' AND source = 'web'
       AND site_key IN ('ts-mc', 'landing-pages')
       AND (event = '$pageview' OR
         (event = 'storm_server_address_copied' AND properties->>'field' = 'address'))
       AND (
         (site_key, host, pathname) IN (
           SELECT site, hostname, path FROM jsonb_to_recordset($2::jsonb)
             AS routes(site text, hostname text, path text)
         )
         OR (event = 'storm_server_address_copied' AND host IS NULL AND pathname IS NULL
           AND (site_key = 'ts-mc' OR properties->>'page_key' = 'the-storm'))
       )
     GROUP BY 1 ORDER BY 1`,
    [now, JSON.stringify(STORM_LANDING_ROUTES)],
  );
  return result.rows;
}
