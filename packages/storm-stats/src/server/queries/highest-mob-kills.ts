import type { Database } from "bun:sqlite";
import { hasPlayerName } from "@shepherdjerred/storm-stats/shared/player-name.ts";
import type {
  BossSlayerRow,
  HighestMobKillRow,
  SurvivalStreakRow,
} from "@shepherdjerred/storm-stats/shared/gameplay-contract.ts";
import { parseNumberRecordJson } from "@shepherdjerred/storm-stats/server/schema.ts";
import { round2 } from "@shepherdjerred/storm-stats/server/time.ts";
import { loadSkinHashLookup } from "./skin-hashes.ts";

/**
 * Aggregates combat once, then joins. A per-player subquery here scanned every
 * mob kill for every player and blocked the server for minutes.
 */
export const HIGHEST_MOB_KILLS_SQL = `
  SELECT p.uuid, p.name, p.mob_kills,
         pr.highest_mob_level_slain AS prog_max,
         c.event_max
  FROM players p
  LEFT JOIN player_progression pr ON pr.player_uuid = p.uuid
  LEFT JOIN (
    SELECT killer_uuid, MAX(mob_level) AS event_max
    FROM combat_events
    WHERE combat_kind = 'pve_kill'
      AND killer_uuid IS NOT NULL
      AND mob_level IS NOT NULL
    GROUP BY killer_uuid
  ) c ON c.killer_uuid = p.uuid`;

export function queryHighestMobKills(db: Database): HighestMobKillRow[] {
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
    >(HIGHEST_MOB_KILLS_SQL)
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
    .filter((r) => r.highestMobLevel > 0 && hasPlayerName(r.name))
    .sort(
      (a, b) =>
        b.highestMobLevel - a.highestMobLevel ||
        b.mobKills - a.mobKills ||
        a.name.localeCompare(b.name),
    )
    .slice(0, 20);
}

const TICKS_PER_HOUR = 72_000;

export function queryBossSlayers(db: Database): BossSlayerRow[] {
  const rows = db
    .query<{ uuid: string; name: string; bosses_slain_json: string }, []>(
      `SELECT p.uuid, p.name, v.bosses_slain_json
       FROM player_vanilla_stats v
       JOIN players p ON p.uuid = v.player_uuid`,
    )
    .all();

  const skinHashOf = loadSkinHashLookup(db);
  const out: BossSlayerRow[] = [];
  for (const r of rows.filter((row) => hasPlayerName(row.name))) {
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

export function querySurvivalStreaks(db: Database): SurvivalStreakRow[] {
  const rows = db
    .query<{ uuid: string; name: string; time_since_death_ticks: number }, []>(
      `SELECT p.uuid, p.name, v.time_since_death_ticks
       FROM player_vanilla_stats v
       JOIN players p ON p.uuid = v.player_uuid
       WHERE v.time_since_death_ticks > 0
       ORDER BY v.time_since_death_ticks DESC, p.name ASC`,
    )
    .all()
    .filter((row) => hasPlayerName(row.name))
    .slice(0, 20);

  const skinHashOf = loadSkinHashLookup(db);
  return rows.map((r) => ({
    uuid: r.uuid,
    name: r.name,
    skinHash: skinHashOf(r.uuid),
    timeSinceDeathTicks: r.time_since_death_ticks,
    hoursSurvived: round2(r.time_since_death_ticks / TICKS_PER_HOUR),
  }));
}
