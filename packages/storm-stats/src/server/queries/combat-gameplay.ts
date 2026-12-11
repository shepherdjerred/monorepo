import type { Database } from "bun:sqlite";
import type { TownSummarySnapshot } from "@shepherdjerred/storm-stats/shared/ingest-domain-schemas.ts";
import type {
  BossSlayerRow,
  GameplayOverviewResponse,
  HighestMobKillRow,
  MobCombatRow,
  PvpLeaderRow,
  PvpOverviewResponse,
  SurvivalStreakRow,
  WeaponStat,
} from "@shepherdjerred/storm-stats/shared/gameplay-contract.ts";
import { loadTownsDirectory } from "./economy.ts";
import { toCombatFeedRow, type RawCombatRow } from "./players.ts";
import { loadSkinHashLookup } from "./skin-hashes.ts";
import {
  parseNumberRecordJson,
  type PlayerGameplayRow,
} from "@shepherdjerred/storm-stats/server/schema.ts";
import {
  computeKdr,
  round2,
  safePercent,
} from "@shepherdjerred/storm-stats/server/time.ts";

const TICKS_PER_HOUR = 72_000;

function queryHighestMobKills(db: Database): HighestMobKillRow[] {
  const rows = db
    .query<
      {
        uuid: string;
        name: string;
        prog_max: number | null;
        event_max: number | null;
        mob_kills: number;
      },
      []
    >(
      `SELECT p.uuid, p.name, p.mob_kills,
              pr.highest_mob_level_slain AS prog_max,
              (SELECT MAX(c.mob_level)
               FROM combat_events c
               WHERE c.killer_uuid = p.uuid AND c.combat_kind = 'pve_kill' AND c.mob_level IS NOT NULL) AS event_max
       FROM players p
       LEFT JOIN player_progression pr ON pr.player_uuid = p.uuid`,
    )
    .all();

  const skinHashOf = loadSkinHashLookup(db);
  return rows
    .map((r) => ({
      uuid: r.uuid,
      name: r.name,
      skinHash: skinHashOf(r.uuid),
      highestMobLevel: Math.max(r.prog_max ?? 0, r.event_max ?? 0),
      mobKills: r.mob_kills,
    }))
    .filter((r) => r.highestMobLevel > 0)
    .sort(
      (a, b) =>
        b.highestMobLevel - a.highestMobLevel ||
        b.mobKills - a.mobKills ||
        a.name.localeCompare(b.name),
    )
    .slice(0, 20);
}

function queryBossSlayers(db: Database): BossSlayerRow[] {
  const rows = db
    .query<{ uuid: string; name: string; bosses_slain_json: string }, []>(
      `SELECT p.uuid, p.name, v.bosses_slain_json
       FROM player_vanilla_stats v
       JOIN players p ON p.uuid = v.player_uuid`,
    )
    .all();

  const skinHashOf = loadSkinHashLookup(db);
  const out: BossSlayerRow[] = [];
  for (const r of rows) {
    const map = parseNumberRecordJson(r.bosses_slain_json);
    const enderDragon = map["ender_dragon"] ?? map["ENDER_DRAGON"] ?? 0;
    const wither = map["wither"] ?? map["WITHER"] ?? 0;
    const warden = map["warden"] ?? map["WARDEN"] ?? 0;
    const elderGuardian = map["elder_guardian"] ?? map["ELDER_GUARDIAN"] ?? 0;
    const totalBosses = enderDragon + wither + warden + elderGuardian;
    if (totalBosses > 0) {
      out.push({
        uuid: r.uuid,
        name: r.name,
        skinHash: skinHashOf(r.uuid),
        enderDragon,
        wither,
        warden,
        elderGuardian,
        totalBosses,
      });
    }
  }

  out.sort(
    (a, b) =>
      b.totalBosses - a.totalBosses ||
      b.enderDragon - a.enderDragon ||
      a.name.localeCompare(b.name),
  );
  return out.slice(0, 20);
}

function querySurvivalStreaks(db: Database): SurvivalStreakRow[] {
  const rows = db
    .query<{ uuid: string; name: string; time_since_death_ticks: number }, []>(
      `SELECT p.uuid, p.name, v.time_since_death_ticks
       FROM player_vanilla_stats v
       JOIN players p ON p.uuid = v.player_uuid
       WHERE v.time_since_death_ticks > 0
       ORDER BY v.time_since_death_ticks DESC, p.name ASC
       LIMIT 20`,
    )
    .all();

  const skinHashOf = loadSkinHashLookup(db);
  return rows.map((r) => ({
    uuid: r.uuid,
    name: r.name,
    skinHash: skinHashOf(r.uuid),
    timeSinceDeathTicks: r.time_since_death_ticks,
    hoursSurvived: round2(r.time_since_death_ticks / TICKS_PER_HOUR),
  }));
}

export function queryPvpOverview(
  db: Database,
  nowIso: string,
): PvpOverviewResponse {
  const countsRow = db
    .query<
      {
        pvp_kills: number;
        mob_kills: number;
        player_deaths: number;
      },
      []
    >(
      `SELECT
         SUM(CASE WHEN combat_kind = 'pvp' THEN 1 ELSE 0 END) AS pvp_kills,
         SUM(CASE WHEN combat_kind = 'pve_kill' THEN 1 ELSE 0 END) AS mob_kills,
         SUM(CASE WHEN combat_kind IN ('pvp', 'pve_death', 'env_death') AND victim_uuid IS NOT NULL THEN 1 ELSE 0 END) AS player_deaths
       FROM combat_events`,
    )
    .get();

  const combatantsRow = db
    .query<{ c: number }, []>(
      `SELECT COUNT(*) AS c FROM (
         SELECT killer_uuid AS uuid FROM combat_events WHERE killer_uuid IS NOT NULL
         UNION
         SELECT victim_uuid AS uuid FROM combat_events WHERE victim_uuid IS NOT NULL
       )`,
    )
    .get();

  const pvpWeaponRows = db
    .query<{ weapon: string; kills: number }, []>(
      `SELECT weapon, COUNT(*) AS kills
       FROM combat_events
       WHERE combat_kind = 'pvp'
       GROUP BY weapon
       ORDER BY kills DESC, weapon ASC
       LIMIT 15`,
    )
    .all();

  const weaponRows =
    pvpWeaponRows.length > 0
      ? pvpWeaponRows
      : db
          .query<{ weapon: string; kills: number }, []>(
            `SELECT weapon, COUNT(*) AS kills
             FROM combat_events
             WHERE combat_kind IN ('pvp', 'pve_kill')
             GROUP BY weapon
             ORDER BY kills DESC, weapon ASC
             LIMIT 15`,
          )
          .all();

  const totalWeaponKills = weaponRows.reduce((acc, r) => acc + r.kills, 0);
  const topWeapons: WeaponStat[] = weaponRows.map((r) => ({
    weapon: r.weapon,
    kills: r.kills,
    sharePercent: safePercent(r.kills, totalWeaponKills),
  }));

  const mobRows = db
    .query<
      {
        mob_type: string;
        killed_by_players: number;
        killed_players: number;
      },
      []
    >(
      `SELECT mob_type,
              SUM(CASE WHEN combat_kind = 'pve_kill' THEN 1 ELSE 0 END) AS killed_by_players,
              SUM(CASE WHEN combat_kind = 'pve_death' THEN 1 ELSE 0 END) AS killed_players
       FROM combat_events
       WHERE mob_type IS NOT NULL
       GROUP BY mob_type
       ORDER BY (killed_players * 5 + killed_by_players) DESC, mob_type ASC
       LIMIT 20`,
    )
    .all();

  const mobBreakdown: MobCombatRow[] = mobRows.map((r) => ({
    mobType: r.mob_type,
    killedByPlayers: r.killed_by_players,
    killedPlayers: r.killed_players,
  }));

  const deadliestMobRow = db
    .query<{ mob_type: string }, []>(
      `SELECT mob_type
       FROM combat_events
       WHERE combat_kind = 'pve_death' AND mob_type IS NOT NULL
       GROUP BY mob_type
       ORDER BY COUNT(*) DESC, mob_type ASC
       LIMIT 1`,
    )
    .get();

  const topWeaponByKillerRows = db
    .query<{ killer_uuid: string; weapon: string; kills: number }, []>(
      `SELECT killer_uuid, weapon, COUNT(*) AS kills
       FROM combat_events
       WHERE killer_uuid IS NOT NULL AND combat_kind IN ('pvp', 'pve_kill')
       GROUP BY killer_uuid, combat_kind, weapon
       ORDER BY CASE WHEN combat_kind = 'pvp' THEN 0 ELSE 1 END ASC, kills DESC, weapon ASC`,
    )
    .all();
  const topWeaponByPlayer = new Map<string, string>();
  for (const row of topWeaponByKillerRows) {
    if (!topWeaponByPlayer.has(row.killer_uuid)) {
      topWeaponByPlayer.set(row.killer_uuid, row.weapon);
    }
  }

  const warriorRows = db
    .query<
      {
        uuid: string;
        name: string;
        pvp_kills: number;
        pvp_deaths: number;
        mob_kills: number;
      },
      []
    >(
      `SELECT uuid, name, pvp_kills, pvp_deaths, mob_kills
       FROM players
       WHERE pvp_kills > 0 OR pvp_deaths > 0 OR mob_kills > 0
       ORDER BY pvp_kills DESC, mob_kills DESC, name ASC
       LIMIT 25`,
    )
    .all();

  const skinHashOf = loadSkinHashLookup(db);
  const topWarriors: PvpLeaderRow[] = warriorRows.map((r) => ({
    uuid: r.uuid,
    name: r.name,
    skinHash: skinHashOf(r.uuid),
    kills: r.pvp_kills,
    deaths: r.pvp_deaths,
    kdr: computeKdr(r.pvp_kills, r.pvp_deaths),
    topWeapon: topWeaponByPlayer.get(r.uuid) ?? null,
    mobKills: r.mob_kills,
  }));

  const recentRows = db
    .query<RawCombatRow, []>(
      `SELECT event_id, occurred_at, combat_kind, killer_uuid, killer_name,
              victim_uuid, victim_name, mob_type, weapon, world, mob_level
       FROM combat_events
       ORDER BY occurred_at DESC
       LIMIT 40`,
    )
    .all();

  return {
    generatedAt: nowIso,
    kpis: {
      totalPvpKills: countsRow?.pvp_kills ?? 0,
      totalMobKills: countsRow?.mob_kills ?? 0,
      totalPlayerDeaths: countsRow?.player_deaths ?? 0,
      uniqueCombatants: combatantsRow?.c ?? 0,
      deadliestWeapon: topWeapons[0]?.weapon ?? null,
      deadliestMob:
        deadliestMobRow?.mob_type ?? mobBreakdown[0]?.mobType ?? null,
    },
    topWarriors,
    topWeapons,
    mobBreakdown,
    recentKills: recentRows.map((row) => toCombatFeedRow(row, skinHashOf)),
    highestMobKills: queryHighestMobKills(db),
    bossSlayers: queryBossSlayers(db),
    survivalStreaks: querySurvivalStreaks(db),
  };
}

export function queryGameplayOverview(
  db: Database,
  nowIso: string,
): GameplayOverviewResponse {
  const gameplayRows = db
    .query<PlayerGameplayRow, []>("SELECT * FROM player_gameplay")
    .all();

  const skinHashOf = loadSkinHashLookup(db);
  const economyTop: GameplayOverviewResponse["economyTop"] = [...gameplayRows]
    .sort(
      (a, b) =>
        b.crystals - a.crystals || a.player_name.localeCompare(b.player_name),
    )
    .slice(0, 20)
    .map((r) => ({
      uuid: r.player_uuid,
      name: r.player_name,
      skinHash: skinHashOf(r.player_uuid),
      crystals: r.crystals,
      townName: r.town_name,
      townKind:
        r.town_kind === "camp" || r.town_kind === "town" ? r.town_kind : null,
    }));

  let towns = loadTownsDirectory(db);
  if (towns.length === 0) {
    const derived = new Map<string, { members: number; claims: number }>();
    for (const r of gameplayRows) {
      if (r.town_name === null || r.town_kind === "camp") {
        continue;
      }
      const existing = derived.get(r.town_name) ?? { members: 0, claims: 0 };
      existing.members += 1;
      existing.claims = Math.max(existing.claims, r.town_claims);
      derived.set(r.town_name, existing);
    }
    towns = [...derived.entries()]
      .map(([name, info]): TownSummarySnapshot => ({
        name,
        members: info.members,
        claims: info.claims,
        kind: "town",
        governorLevel: 0,
        treasury: 0,
        createdAt: null,
        ownerName: null,
        homeWorld: null,
        homeX: null,
        homeZ: null,
        activeLeases: 0,
        stargates: 0,
      }))
      .sort((a, b) => b.members - a.members || a.name.localeCompare(b.name));
  }

  const skillsTop = [...gameplayRows]
    .sort(
      (a, b) =>
        b.power_level - a.power_level ||
        b.top_skill_level - a.top_skill_level ||
        a.player_name.localeCompare(b.player_name),
    )
    .slice(0, 20)
    .map((r) => ({
      uuid: r.player_uuid,
      name: r.player_name,
      skinHash: skinHashOf(r.player_uuid),
      powerLevel: r.power_level,
      topSkill: r.top_skill,
      topSkillLevel: r.top_skill_level,
    }));

  const rwfTop = gameplayRows
    .filter((r) => r.rwf_matches > 0)
    .sort(
      (a, b) =>
        b.rwf_wins - a.rwf_wins ||
        b.rwf_kills - a.rwf_kills ||
        b.rwf_matches - a.rwf_matches ||
        a.player_name.localeCompare(b.player_name),
    )
    .slice(0, 20)
    .map((r) => ({
      uuid: r.player_uuid,
      name: r.player_name,
      skinHash: skinHashOf(r.player_uuid),
      matches: r.rwf_matches,
      wins: r.rwf_wins,
      losses: r.rwf_losses,
      kills: r.rwf_kills,
      deaths: r.rwf_deaths,
    }));

  const arenaEntries: {
    arena: string;
    uuid: string;
    name: string;
    skinHash: string | null;
    bestWave: number;
  }[] = [];
  for (const r of gameplayRows) {
    const waves = parseNumberRecordJson(r.arena_waves_json);
    for (const [arena, bestWave] of Object.entries(waves)) {
      if (bestWave > 0) {
        arenaEntries.push({
          arena,
          uuid: r.player_uuid,
          name: r.player_name,
          skinHash: skinHashOf(r.player_uuid),
          bestWave,
        });
      }
    }
  }
  arenaEntries.sort(
    (a, b) =>
      b.bestWave - a.bestWave ||
      a.arena.localeCompare(b.arena) ||
      a.name.localeCompare(b.name),
  );

  const questsTop = gameplayRows
    .filter((r) => r.quests_completed > 0)
    .sort(
      (a, b) =>
        b.quests_completed - a.quests_completed ||
        b.power_level - a.power_level ||
        a.player_name.localeCompare(b.player_name),
    )
    .slice(0, 20)
    .map((r) => ({
      uuid: r.player_uuid,
      name: r.player_name,
      skinHash: skinHashOf(r.player_uuid),
      questsCompleted: r.quests_completed,
      powerLevel: r.power_level,
    }));

  return {
    generatedAt: nowIso,
    economyTop,
    towns,
    skillsTop,
    rwfTop,
    arenaTop: arenaEntries.slice(0, 25),
    questsTop,
  };
}
