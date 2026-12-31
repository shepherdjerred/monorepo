import type { ViewerRole } from "@shepherdjerred/storm-stats/shared/contract.ts";
import { hasPlayerName } from "@shepherdjerred/storm-stats/shared/player-name.ts";
import type { Database } from "bun:sqlite";

/**
 * Known non-human / automated-probe identities filtered from human analytics.
 *
 * - Citizens2 NPCs always generate RFC 4122 version-2 UUIDs (character 15 is '2').
 *   Real Mojang accounts are v4, offline accounts are v3, and Floodgate Bedrock
 *   accounts are v0 (`00000000-0000-0000-0009-...`).
 * - Known server-list monitor bots (such as `MCList`) complete a ~34s join/quit
 *   probe and should remain inspectable in staff views without skewing human
 *   KPI averages or first-session engagement.
 */
export const MONITOR_BOT_UUIDS: readonly string[] = [
  // MCList server-list availability checker (DE, ~34s periodic join/quit probes).
  "807ed616-a77d-4a4a-9a0f-b3932ed1bbee",
];

/**
 * The server owner's account (`XiguaJerred`). The waking-hours virtual host
 * presence uses this same UUID (see `hostPresence.playerUuid` in the game
 * server's `discord.yml`), so excluding this one UUID removes both the real
 * account and the virtual presence entry from audience numbers.
 */
export const OWNER_PLAYER_UUID = "455dad50-64e1-45ce-a45e-550b90c1d7b0";

/**
 * The one shared exclusion for every player-growth / playtime surface
 * (SJ-301): monitor bots plus the owner. All audience counts in storm-stats
 * filter through this list so the overview, trends, journey, directory, and
 * presence numbers agree. Staff diagnostics do not use it — excluded players
 * stay inspectable there, like the monitor bot precedent below.
 */
export const ANALYTICS_EXCLUDED_UUIDS: readonly string[] = [
  ...MONITOR_BOT_UUIDS,
  OWNER_PLAYER_UUID,
];

const MONITOR_BOT_UUID_SET = new Set(MONITOR_BOT_UUIDS);
const ANALYTICS_EXCLUDED_UUID_SET = new Set(ANALYTICS_EXCLUDED_UUIDS);

export function isCitizensNpcUuid(uuid: string | null | undefined): boolean {
  return (
    uuid !== null &&
    uuid !== undefined &&
    uuid.length >= 15 &&
    uuid.charAt(14) === "2"
  );
}

export function isMonitorBotUuid(uuid: string): boolean {
  return MONITOR_BOT_UUID_SET.has(uuid.toLowerCase());
}

export function isAnalyticsExcludedUuid(
  uuid: string | null | undefined,
): boolean {
  return (
    uuid !== null &&
    uuid !== undefined &&
    ANALYTICS_EXCLUDED_UUID_SET.has(uuid.toLowerCase())
  );
}

/** Drops shared-exclusion entries from a UUID-bearing list (presence, directory rows). */
export function excludeAnalyticsUuids<T extends { readonly uuid: string }>(
  items: readonly T[],
): T[] {
  return items.filter((item) => !isAnalyticsExcludedUuid(item.uuid));
}

/**
 * The directory rows a viewer may list. Staff see everyone; the public sees
 * named humans, filtered before sorting and paging so positions have no gaps.
 */
export function listablePlayers<
  T extends { readonly uuid: string; readonly name: string },
>(rows: T[], viewer: ViewerRole): T[] {
  return viewer === "staff"
    ? rows
    : excludeAnalyticsUuids(rows).filter((row) => hasPlayerName(row.name));
}

/** Excludes the shared analytics exclusion from player-keyed maps before computing audience summaries. */
export function filterHumanEntries<T>(entries: ReadonlyMap<string, T>): T[] {
  const result: T[] = [];
  for (const [uuid, value] of entries) {
    if (!isAnalyticsExcludedUuid(uuid)) {
      result.push(value);
    }
  }
  return result;
}

/**
 * SQLite predicate fragment (`IN (...)`) for excluding known monitor bot UUIDs.
 * Every entry is a static lowercase UUID literal from `MONITOR_BOT_UUIDS`.
 */
export const MONITOR_BOT_UUIDS_SQL_LIST = MONITOR_BOT_UUIDS.map(
  (uuid) => `'${uuid}'`,
).join(", ");

/**
 * SQLite predicate fragment (`IN (...)`) for the shared analytics exclusion.
 * Every entry is a static lowercase UUID literal from `ANALYTICS_EXCLUDED_UUIDS`.
 */
export const ANALYTICS_EXCLUDED_UUIDS_SQL_LIST = ANALYTICS_EXCLUDED_UUIDS.map(
  (uuid) => `'${uuid}'`,
).join(", ");

export function purgeCitizensNpcRows(db: Database): void {
  const npcPlayers = db
    .query<{ c: number }, []>(
      "SELECT COUNT(*) AS c FROM players WHERE substr(uuid, 15, 1) = '2'",
    )
    .get();
  const npcCombat = db
    .query<{ c: number }, []>(
      `SELECT COUNT(*) AS c FROM combat_events
       WHERE substr(killer_uuid, 15, 1) = '2' OR substr(victim_uuid, 15, 1) = '2'`,
    )
    .get();
  if ((npcPlayers?.c ?? 0) === 0 && (npcCombat?.c ?? 0) === 0) {
    return;
  }
  const runPurge = db.transaction(() => {
    // Undo session death increments caused by Citizens NPC killers before removing their combat rows.
    const npcKillerDeaths = db
      .query<
        {
          session_id: string | null;
          victim_uuid: string;
          occurred_at: string;
        },
        []
      >(
        `SELECT session_id, victim_uuid, occurred_at
         FROM combat_events
         WHERE substr(killer_uuid, 15, 1) = '2'
           AND victim_uuid IS NOT NULL
           AND substr(victim_uuid, 15, 1) != '2'`,
      )
      .all();
    for (const row of npcKillerDeaths) {
      if (row.session_id !== null) {
        const direct = db
          .query(
            `UPDATE sessions
             SET deaths = MAX(0, deaths - 1)
             WHERE session_id = ? AND player_uuid = ?`,
          )
          .run(row.session_id, row.victim_uuid);
        if (direct.changes > 0) {
          continue;
        }
      }
      db.query(
        `UPDATE sessions
         SET deaths = MAX(0, deaths - 1)
         WHERE session_id = (
           SELECT session_id FROM sessions
           WHERE player_uuid = ? AND deaths > 0
             AND started_at <= ?
             AND (ended_at IS NULL OR ended_at >= ?)
           ORDER BY started_at DESC LIMIT 1
         )`,
      ).run(row.victim_uuid, row.occurred_at, row.occurred_at);
    }

    db.run(
      `DELETE FROM combat_events
       WHERE substr(killer_uuid, 15, 1) = '2' OR substr(victim_uuid, 15, 1) = '2'`,
    );
    db.run("DELETE FROM players WHERE substr(uuid, 15, 1) = '2'");
    db.run(
      `UPDATE players
       SET pvp_kills = (
         SELECT COUNT(*) FROM combat_events
         WHERE combat_kind = 'pvp' AND killer_uuid = players.uuid
       ),
       pvp_deaths = (
         SELECT COUNT(*) FROM combat_events
         WHERE combat_kind = 'pvp' AND victim_uuid = players.uuid
       )`,
    );
    db.run(
      `UPDATE sessions
       SET pvp_kills = (
         SELECT COUNT(*) FROM combat_events
         WHERE combat_kind = 'pvp'
           AND session_id = sessions.session_id
           AND killer_uuid = sessions.player_uuid
       )`,
    );
  });
  runPurge();
}
