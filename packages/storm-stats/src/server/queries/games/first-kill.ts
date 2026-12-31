import type { Database } from "bun:sqlite";
import { sinceStatsStart } from "@shepherdjerred/storm-stats/server/next/rules/since-2026.ts";
import type { SearchAndDestroy } from "@shepherdjerred/storm-stats/shared/next/games.ts";

/** Below this many matches a share says little. */
const MIN_MATCHES = 20;

/**
 * Whether the side with the first kill wins. Teams come from the killer's
 * scoreboard line, or the other side from the victim's: a bot has no id, so a
 * first kill between two bots can't be placed and its match is left out. Only
 * the two counts leave the server.
 */
export function firstKillRecord(db: Database): SearchAndDestroy["firstKill"] {
  const rows = db
    .query<
      {
        winner: string;
        killerTeam: string | null;
        victimTeam: string | null;
      },
      []
    >(
      `SELECT m.winner_team AS winner, killer.team AS killerTeam,
              victim.team AS victimTeam
       FROM rwf_matches m
       JOIN rwf_kills k ON k.match_id = m.match_id
         AND k.sequence = (SELECT MIN(sequence) FROM rwf_kills
                           WHERE match_id = m.match_id AND killer_kind != 'none')
       LEFT JOIN rwf_match_players killer
         ON killer.match_id = m.match_id AND killer.player_uuid = k.killer_uuid
       LEFT JOIN rwf_match_players victim
         ON victim.match_id = m.match_id AND victim.player_uuid = k.victim_uuid
       WHERE m.winner_team IS NOT NULL AND ${sinceStatsStart("m.ended_at")}`,
    )
    .all();
  const placed = rows.flatMap(({ winner, killerTeam, victimTeam }) => {
    if (killerTeam !== null) return [killerTeam === winner];
    return victimTeam === null ? [] : [victimTeam !== winner];
  });
  return placed.length < MIN_MATCHES
    ? null
    : { matches: placed.length, won: placed.filter(Boolean).length };
}
