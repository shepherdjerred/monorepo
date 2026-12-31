/**
 * The first Pacific day of the server's own records. It is not the stats start
 * (`STATS_START_DAY`, 2026-01-01). That one bounds dated rows by when they
 * happened. Balances and lifetime counts have no date, so accounts that left
 * years ago would fill the rankings; this one decides which accounts to list.
 */
export const RECORDS_BEGAN_DAY = "2026-11-25";
/** Midnight Pacific on that day, as stored times are written (UTC). */
export const RECORDS_BEGAN_AT = "2026-11-25T08:00:00.000Z";

/** With its table, since a bare `player_uuid` would name the session's own. */
type PlayerId = `${string}.${"uuid" | "player_uuid"}` | "?1";

/**
 * The SQL condition keeping people who have played since records began: they
 * had a session on the server that started or ended since then.
 *
 * `players.last_seen_at` does not say this: the game server sends a snapshot of
 * every saved player every few hours, away or not, and each one moves it.
 */
export function playedSinceRecordsBegan(player: PlayerId): string {
  return `EXISTS (
    SELECT 1 FROM sessions AS played WHERE played.player_uuid = ${player}
    AND (played.started_at >= '${RECORDS_BEGAN_AT}' OR played.ended_at >= '${RECORDS_BEGAN_AT}')
  )`;
}
