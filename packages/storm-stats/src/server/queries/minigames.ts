import type { Database } from "bun:sqlite";
import type { MinigamesOverviewResponse } from "@shepherdjerred/storm-stats/shared/domain-contracts.ts";
import {
  ArenaRunModeSchema,
  type ArenaRunMode,
  type RwfBotSnapshot,
  type RwfMapSnapshot,
} from "@shepherdjerred/storm-stats/shared/ingest-domain-schemas.ts";
import { loadServerState } from "@shepherdjerred/storm-stats/server/player-activity.ts";
import { loadSkinHashLookup, type SkinHashLookup } from "./skin-hashes.ts";
import {
  parseNumberRecordJson,
  type PlayerGameplayRow,
} from "@shepherdjerred/storm-stats/server/schema.ts";
import {
  parseStoredHealthJson,
  type PlayerArenaDetailRow,
  type PlayerRwfDetailRow,
  type RwfBotRow,
  type RwfMapStatsRow,
} from "@shepherdjerred/storm-stats/server/schema-domains.ts";
import {
  computeKdr,
  safePercent,
} from "@shepherdjerred/storm-stats/server/time.ts";

export function parseArenaRunMode(raw: string): ArenaRunMode {
  const parsed = ArenaRunModeSchema.safeParse(raw);
  return parsed.success ? parsed.data : "classic";
}

function queryRwfKits(db: Database): MinigamesOverviewResponse["rwfKits"] {
  const rows = db
    .query<
      {
        kit: string;
        matches: number;
        wins: number;
        kills: number;
        assists: number;
        deaths: number;
        unique_players: number;
      },
      []
    >(
      `SELECT kit,
              SUM(matches) AS matches,
              SUM(wins) AS wins,
              SUM(kills) AS kills,
              SUM(assists) AS assists,
              SUM(deaths) AS deaths,
              COUNT(DISTINCT player_uuid) AS unique_players
       FROM player_rwf_kits
       GROUP BY kit
       ORDER BY matches DESC, wins DESC, kit ASC`,
    )
    .all();

  return rows.map((r) => ({
    kit: r.kit,
    matches: r.matches,
    wins: r.wins,
    winRate: safePercent(r.wins, r.matches),
    kills: r.kills,
    assists: r.assists,
    deaths: r.deaths,
    kdr: computeKdr(r.kills, r.deaths),
    uniquePlayers: r.unique_players,
  }));
}

function queryRwfRecentMatches(
  db: Database,
): MinigamesOverviewResponse["rwfRecentMatches"] {
  const matchRows = db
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
      []
    >(
      `SELECT match_id, map_id, started_at, ended_at, duration_ms,
              winner_team, end_reason, humans_count, bots_count
       FROM rwf_matches
       ORDER BY ended_at DESC
       LIMIT 25`,
    )
    .all();

  const mvpStmt = db.query<{ player_name: string; kills: number }, [string]>(
    `SELECT player_name, kills
     FROM rwf_match_players
     WHERE match_id = ?
     ORDER BY kills DESC, damage_dealt DESC, player_name ASC
     LIMIT 1`,
  );

  return matchRows.map((m) => {
    const mvp = mvpStmt.get(m.match_id);
    return {
      matchId: m.match_id,
      mapId: m.map_id,
      startedAt: m.started_at,
      endedAt: m.ended_at,
      durationMs: m.duration_ms,
      winnerTeam: m.winner_team,
      endReason: m.end_reason,
      humansCount: m.humans_count,
      botsCount: m.bots_count,
      mvpName: mvp?.player_name ?? null,
      mvpKills: mvp?.kills ?? 0,
    };
  });
}

const ZERO_RWF_DETAIL: Omit<PlayerRwfDetailRow, "player_uuid" | "captured_at"> =
  {
    assists: 0,
    suicides: 0,
    win_streak: 0,
    best_win_streak: 0,
    best_killstreak: 0,
    time_ms: 0,
    steaks: 0,
    arms: 0,
    defuses: 0,
    explosions: 0,
    damage_dealt: 0,
    shots_fired: 0,
    shots_hit: 0,
    kits_owned: 0,
  };

function toRwfLeaderRow(
  g: PlayerGameplayRow,
  detail: PlayerRwfDetailRow | undefined,
  skinHashOf: SkinHashLookup,
): MinigamesOverviewResponse["rwfLeaders"][number] {
  const d = detail ?? ZERO_RWF_DETAIL;
  return {
    uuid: g.player_uuid,
    name: g.player_name,
    skinHash: skinHashOf(g.player_uuid),
    matches: g.rwf_matches,
    wins: g.rwf_wins,
    losses: g.rwf_losses,
    winRate: safePercent(g.rwf_wins, g.rwf_matches),
    kills: g.rwf_kills,
    assists: d.assists,
    deaths: g.rwf_deaths,
    kdr: computeKdr(g.rwf_kills, g.rwf_deaths),
    winStreak: d.win_streak,
    bestWinStreak: d.best_win_streak,
    bestKillstreak: d.best_killstreak,
    arms: d.arms,
    defuses: d.defuses,
    explosions: d.explosions,
    damageDealt: d.damage_dealt,
    accuracyPercent: safePercent(d.shots_hit, d.shots_fired),
    kitsOwned: d.kits_owned,
  };
}

function queryRwfSection(
  db: Database,
  gameplayRows: readonly PlayerGameplayRow[],
  activeMatches: number,
): Pick<
  MinigamesOverviewResponse,
  | "rwfKpis"
  | "rwfLeaders"
  | "rwfKits"
  | "rwfMaps"
  | "rwfRecentMatches"
  | "rwfBots"
> {
  const rwfDetailRows = db
    .query<PlayerRwfDetailRow, []>("SELECT * FROM player_rwf_detail")
    .all();
  const detailByUuid = new Map(rwfDetailRows.map((r) => [r.player_uuid, r]));

  const skinHashOf = loadSkinHashLookup(db);
  const rwfPlayers = gameplayRows.filter((r) => r.rwf_matches > 0);
  const rwfLeaders = rwfPlayers
    .map((g) => toRwfLeaderRow(g, detailByUuid.get(g.player_uuid), skinHashOf))
    .sort(
      (a, b) =>
        b.wins - a.wins ||
        b.kills - a.kills ||
        b.matches - a.matches ||
        a.name.localeCompare(b.name),
    )
    .slice(0, 30);

  const mapRows = db
    .query<RwfMapStatsRow, []>(
      `SELECT * FROM rwf_map_stats ORDER BY matches DESC, map_id ASC`,
    )
    .all();
  const rwfMaps: RwfMapSnapshot[] = mapRows.map((m) => ({
    mapId: m.map_id,
    matches: m.matches,
    redWins: m.red_wins,
    blueWins: m.blue_wins,
    draws: m.draws,
    avgDurationMs: m.avg_duration_ms,
    totalKills: m.total_kills,
    totalArms: m.total_arms,
    totalDefuses: m.total_defuses,
  }));

  const botRows = db
    .query<RwfBotRow, []>(
      `SELECT * FROM rwf_bots ORDER BY mu DESC, wins DESC, display_name ASC`,
    )
    .all();
  const rwfBots: RwfBotSnapshot[] = botRows.map((b) => ({
    personalityId: b.personality_id,
    displayName: b.display_name,
    matches: b.matches,
    wins: b.wins,
    kills: b.kills,
    deaths: b.deaths,
    plants: b.plants,
    defuses: b.defuses,
    mu: b.mu,
    sigma: b.sigma,
  }));

  const matchCount =
    db.query<{ c: number }, []>("SELECT COUNT(*) AS c FROM rwf_matches").get()
      ?.c ?? 0;
  const mpSums = db
    .query<
      { kills: number | null; arms: number | null; defuses: number | null },
      []
    >(
      `SELECT SUM(kills) AS kills, SUM(arms) AS arms, SUM(defuses) AS defuses
       FROM rwf_match_players`,
    )
    .get();
  const mapMatches = rwfMaps.reduce((s, m) => s + m.matches, 0);
  const mapKills = rwfMaps.reduce((s, m) => s + m.totalKills, 0);
  const mapArms = rwfMaps.reduce((s, m) => s + m.totalArms, 0);
  const mapDefuses = rwfMaps.reduce((s, m) => s + m.totalDefuses, 0);
  const playerKills = rwfPlayers.reduce((s, p) => s + p.rwf_kills, 0);
  const playerArms = rwfDetailRows.reduce((s, d) => s + d.arms, 0);
  const playerDefuses = rwfDetailRows.reduce((s, d) => s + d.defuses, 0);

  return {
    rwfKpis: {
      totalMatches: Math.max(matchCount, mapMatches),
      totalKills: Math.max(mapKills, playerKills, mpSums?.kills ?? 0),
      totalArms: Math.max(mapArms, playerArms, mpSums?.arms ?? 0),
      totalDefuses: Math.max(mapDefuses, playerDefuses, mpSums?.defuses ?? 0),
      uniquePlayers: rwfPlayers.length,
      activeMatches,
    },
    rwfLeaders,
    rwfKits: queryRwfKits(db),
    rwfMaps,
    rwfRecentMatches: queryRwfRecentMatches(db),
    rwfBots,
  };
}

function queryArenaSection(
  db: Database,
  gameplayRows: readonly PlayerGameplayRow[],
  activeRuns: number,
): Pick<
  MinigamesOverviewResponse,
  "arenaKpis" | "arenaLeaders" | "arenaRecentRuns" | "survivalArenaLeaders"
> {
  const arenaDetails = db
    .query<PlayerArenaDetailRow, []>("SELECT * FROM player_arena_detail")
    .all();
  const detailByUuid = new Map(arenaDetails.map((r) => [r.player_uuid, r]));

  const skinHashOf = loadSkinHashLookup(db);
  const arenaLeaders: MinigamesOverviewResponse["arenaLeaders"] = [];
  let maxWaveFromPlayers = 0;

  for (const g of gameplayRows) {
    const waves = parseNumberRecordJson(g.arena_waves_json);
    const detail = detailByUuid.get(g.player_uuid);
    for (const [arena, bestWave] of Object.entries(waves)) {
      if (bestWave > 0) {
        maxWaveFromPlayers = Math.max(maxWaveFromPlayers, bestWave);
        arenaLeaders.push({
          arena,
          uuid: g.player_uuid,
          name: g.player_name,
          skinHash: skinHashOf(g.player_uuid),
          bestWave,
          runs: detail?.runs ?? 0,
          victories: detail?.victories ?? 0,
          vaultsClaimed: detail?.vaults_claimed ?? 0,
          favoriteClass: detail?.favorite_class ?? null,
        });
      }
    }
  }
  arenaLeaders.sort(
    (a, b) =>
      b.bestWave - a.bestWave ||
      b.victories - a.victories ||
      a.name.localeCompare(b.name),
  );

  const runRows = db
    .query<
      {
        run_id: string;
        arena_id: string;
        mode: string;
        started_at: string;
        ended_at: string;
        waves_cleared: number;
        victory: number;
        ominous_tier: number;
        player_count: number;
      },
      []
    >(
      `SELECT r.run_id, r.arena_id, r.mode, r.started_at, r.ended_at,
              r.waves_cleared, r.victory, r.ominous_tier,
              COUNT(rp.id) AS player_count
       FROM arena_runs r
       LEFT JOIN arena_run_players rp ON rp.run_id = r.run_id
       GROUP BY r.run_id
       ORDER BY r.ended_at DESC
       LIMIT 25`,
    )
    .all();

  const runAgg = db
    .query<
      {
        total_runs: number;
        victories: number | null;
        max_wave: number | null;
      },
      []
    >(
      `SELECT COUNT(*) AS total_runs,
              SUM(victory) AS victories,
              MAX(waves_cleared) AS max_wave
       FROM arena_runs`,
    )
    .get();
  const runVaults =
    db
      .query<{ v: number | null }, []>(
        "SELECT SUM(vaults_claimed) AS v FROM arena_run_players",
      )
      .get()?.v ?? 0;

  const detailVaults = arenaDetails.reduce((s, d) => s + d.vaults_claimed, 0);

  const survivalRows = db
    .query<
      {
        arena_id: string;
        player_uuid: string;
        name: string;
        runs: number;
        xp: number;
        best_event: string | null;
      },
      []
    >(
      `SELECT s.arena_id, s.player_uuid, p.name, s.runs, s.xp, s.best_event
       FROM player_survival_arena s
       JOIN players p ON p.uuid = s.player_uuid
       ORDER BY s.xp DESC, s.runs DESC, p.name ASC
       LIMIT 25`,
    )
    .all();

  return {
    arenaKpis: {
      totalRuns: runAgg?.total_runs ?? 0,
      totalVictories: runAgg?.victories ?? 0,
      highestWave: Math.max(maxWaveFromPlayers, runAgg?.max_wave ?? 0),
      totalVaultsClaimed: Math.max(detailVaults, runVaults),
      activeRuns,
    },
    arenaLeaders: arenaLeaders.slice(0, 25),
    arenaRecentRuns: runRows.map((r) => ({
      runId: r.run_id,
      arenaId: r.arena_id,
      mode: parseArenaRunMode(r.mode),
      startedAt: r.started_at,
      endedAt: r.ended_at,
      wavesCleared: r.waves_cleared,
      victory: r.victory === 1,
      ominousTier: r.ominous_tier,
      playerCount: r.player_count,
    })),
    survivalArenaLeaders: survivalRows.map((r) => ({
      arenaId: r.arena_id,
      uuid: r.player_uuid,
      name: r.name,
      skinHash: skinHashOf(r.player_uuid),
      runs: r.runs,
      xp: r.xp,
      bestEvent: r.best_event,
    })),
  };
}

export function queryMinigamesOverview(
  db: Database,
  nowIso: string,
): MinigamesOverviewResponse {
  const { row: state } = loadServerState(db, nowIso);
  const health = parseStoredHealthJson(state.health_json);
  const gameplayRows = db
    .query<PlayerGameplayRow, []>("SELECT * FROM player_gameplay")
    .all();

  return {
    generatedAt: nowIso,
    ...queryRwfSection(db, gameplayRows, health?.activeRwfMatches ?? 0),
    ...queryArenaSection(db, gameplayRows, health?.activeArenaRuns ?? 0),
  };
}
