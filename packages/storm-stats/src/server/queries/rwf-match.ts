import type { Database } from "bun:sqlite";
import type {
  RwfMatchDetailResponse,
  RwfMatchPlayerView,
} from "@shepherdjerred/storm-stats/shared/domain-contracts.ts";
import { loadSkinHashLookup } from "./skin-hashes.ts";

export function queryRwfMatchDetail(
  db: Database,
  matchId: string,
  nowIso: string,
): RwfMatchDetailResponse | null {
  const match = db
    .query<
      {
        match_id: string;
        map_id: string;
        started_at: string;
        ended_at: string;
        duration_ms: number;
        winner_team: string | null;
        end_reason: string;
        humans_count: number;
        bots_count: number;
      },
      [string]
    >(
      `SELECT match_id, map_id, started_at, ended_at, duration_ms,
              winner_team, end_reason, humans_count, bots_count
       FROM rwf_matches
       WHERE match_id = ?`,
    )
    .get(matchId);
  if (match === null) {
    return null;
  }

  const playerRows = db
    .query<
      {
        player_uuid: string | null;
        player_name: string;
        team: string;
        kit: string | null;
        outcome: string;
        kills: number;
        deaths: number;
        assists: number;
        damage_dealt: number;
        damage_taken: number;
        arms: number;
        defuses: number;
        explosions: number;
        streaks_earned: number;
        ability_uses: number;
        shots_fired: number;
        shots_hit: number;
        steaks: number;
        time_alive_ms: number;
        credits_paid: number;
      },
      [string]
    >(
      `SELECT player_uuid, player_name, team, kit, outcome,
              kills, deaths, assists, damage_dealt, damage_taken,
              arms, defuses, explosions, streaks_earned, ability_uses,
              shots_fired, shots_hit, steaks, time_alive_ms, credits_paid
       FROM rwf_match_players
       WHERE match_id = ?
       ORDER BY kills DESC, damage_dealt DESC, player_name ASC`,
    )
    .all(matchId);

  const skinHashOf = loadSkinHashLookup(db);
  const players: RwfMatchPlayerView[] = playerRows.map((p) => ({
    uuid: p.player_uuid,
    name: p.player_name,
    skinHash: skinHashOf(p.player_uuid),
    team: p.team,
    kit: p.kit,
    outcome: p.outcome,
    kills: p.kills,
    deaths: p.deaths,
    assists: p.assists,
    damageDealt: p.damage_dealt,
    damageTaken: p.damage_taken,
    arms: p.arms,
    defuses: p.defuses,
    explosions: p.explosions,
    streaksEarned: p.streaks_earned,
    abilityUses: p.ability_uses,
    shotsFired: p.shots_fired,
    shotsHit: p.shots_hit,
    steaks: p.steaks,
    timeAliveMs: p.time_alive_ms,
    creditsPaid: p.credits_paid,
  }));

  return {
    generatedAt: nowIso,
    matchId: match.match_id,
    mapId: match.map_id,
    startedAt: match.started_at,
    endedAt: match.ended_at,
    durationMs: match.duration_ms,
    winnerTeam: match.winner_team,
    endReason: match.end_reason,
    humansCount: match.humans_count,
    botsCount: match.bots_count,
    players,
  };
}
