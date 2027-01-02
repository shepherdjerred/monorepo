/** Boards from Minecraft's own statistics files, which are all time. */
import type { Database } from "bun:sqlite";
import { parseNumberRecordJson } from "@shepherdjerred/storm-stats/server/schema.ts";
import type { Board, Entry } from "./entry.ts";

const TICKS_PER_HOUR = 72_000;
const CM_PER_KM = 100_000;

type Column =
  | "time_since_death_ticks"
  | "blocks_mined"
  | "ores_mined"
  | "distance_elytra_cm"
  | "fish_caught"
  | "villager_trades";

function counted(column: Column, per = 1): Board {
  return (db) =>
    db
      .query<{ uuid: string; name: string; value: number }, []>(
        `SELECT p.uuid, p.name, v.${column} AS value
         FROM player_vanilla_stats AS v
         JOIN players AS p ON p.uuid = v.player_uuid`,
      )
      .all()
      .map((row) => ({ ...row, value: row.value / per }));
}

export const survival = counted("time_since_death_ticks", TICKS_PER_HOUR);
export const blocks = counted("blocks_mined");
export const ores = counted("ores_mined");
export const elytra = counted("distance_elytra_cm", CM_PER_KM);
export const fish = counted("fish_caught");
export const trades = counted("villager_trades");

const BOSSES = {
  dragon: "ender_dragon",
  wither: "wither",
  warden: "warden",
  elder: "elder_guardian",
} as const;

/** Kills of each boss in one account's statistics, whichever case the id is in. */
export function bossKills(slain: string) {
  const counts = parseNumberRecordJson(slain);
  const of = (boss: string) => counts[boss] ?? counts[boss.toUpperCase()] ?? 0;
  return {
    dragon: of(BOSSES.dragon),
    wither: of(BOSSES.wither),
    warden: of(BOSSES.warden),
    elder: of(BOSSES.elder),
  };
}

export function bosses(db: Database): Entry[] {
  return db
    .query<{ uuid: string; name: string; slain: string }, []>(
      `SELECT p.uuid, p.name, v.bosses_slain_json AS slain
       FROM player_vanilla_stats AS v
       JOIN players AS p ON p.uuid = v.player_uuid`,
    )
    .all()
    .map(({ uuid, name, slain }) => {
      const details = bossKills(slain);
      return {
        uuid,
        name,
        value: details.dragon + details.wither + details.warden + details.elder,
        tiebreak: [details.dragon],
        details,
      };
    });
}
