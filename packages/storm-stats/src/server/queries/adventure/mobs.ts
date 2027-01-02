import type { Database } from "bun:sqlite";
import { countedPlayers } from "@shepherdjerred/storm-stats/server/next/rules/rankings.ts";
import { sinceStatsStart } from "@shepherdjerred/storm-stats/server/next/rules/since-2026.ts";
import { parseNumberRecordJson } from "@shepherdjerred/storm-stats/server/schema.ts";
import {
  DEATH_CAUSES,
  type BossSlayer,
  type DeathCause,
  type MobsResponse,
} from "@shepherdjerred/storm-stats/shared/next/adventure.ts";
import { byCount, people } from "./people.ts";

const PIGLIN = "ZOMBIFIED_PIGLIN";
const MOBS_LISTED = 14;
const WEAPONS_LISTED = 8;
const FIGHTS_LISTED = 10;
const SLAYERS_LISTED = 20;

/** The game's damage causes, grouped. Anything else is "other". */
const ENVIRONMENT: ReadonlyMap<string, DeathCause> = new Map([
  ["FALL", "falling"],
  ["FLY_INTO_WALL", "falling"],
  ["LAVA", "fire"],
  ["FIRE", "fire"],
  ["FIRE_TICK", "fire"],
  ["HOT_FLOOR", "fire"],
  ["CAMPFIRE", "fire"],
  ["VOID", "void"],
  ["DROWNING", "drowning"],
]);

type Combat = {
  id: string;
  at: string;
  kind: "pvp" | "pve_kill" | "pve_death" | "env_death";
  killerUuid: string | null;
  killerName: string | null;
  victimUuid: string | null;
  victimName: string | null;
  mob: string | null;
  weapon: string;
};

/** Survival combat since 2026, newest first. No world: it is never shown. */
function combat(db: Database): Combat[] {
  return db
    .query<Combat, []>(
      `SELECT event_id AS id, occurred_at AS at, combat_kind AS kind,
              killer_uuid AS killerUuid, killer_name AS killerName,
              victim_uuid AS victimUuid, victim_name AS victimName,
              mob_type AS mob, weapon
       FROM combat_events
       WHERE ${sinceStatsStart("occurred_at")}
       ORDER BY occurred_at DESC, event_id`,
    )
    .all();
}

/** How many times each key comes up, most first. */
function tally<Key extends string>(keys: readonly Key[]): [Key, number][] {
  const counts = new Map<Key, number>();
  for (const key of keys) counts.set(key, (counts.get(key) ?? 0) + 1);
  return [...counts].toSorted(
    ([a, first], [b, second]) => second - first || a.localeCompare(b),
  );
}

/** Mobs by type. An NPC is not a mob to list. */
function mobCounts(events: readonly Combat[]) {
  return tally(
    events.flatMap(({ mob }) => (mob === null || mob === "NPC" ? [] : [mob])),
  ).map(([mob, count]) => ({ mob: mob.toLowerCase(), count }));
}

function cause({ kind, weapon }: Combat): DeathCause {
  if (kind === "pve_death") return "mobs";
  if (kind === "pvp") return "players";
  return ENVIRONMENT.get(weapon) ?? "other";
}

/** Boss kills from Minecraft's own statistics, which are all time. */
function bossSlayers(db: Database): BossSlayer[] {
  const who = people(db);
  const rows = db
    .query<{ uuid: string; name: string; bosses: string }, []>(
      `SELECT p.uuid, p.name, v.bosses_slain_json AS bosses
       FROM player_vanilla_stats AS v
       JOIN players AS p ON p.uuid = v.player_uuid`,
    )
    .all()
    .map((row) => {
      const counts = parseNumberRecordJson(row.bosses);
      const dragon = counts["ender_dragon"] ?? 0;
      const wither = counts["wither"] ?? 0;
      const warden = counts["warden"] ?? 0;
      const elder = counts["elder_guardian"] ?? 0;
      const total = dragon + wither + warden + elder;
      return { ...row, dragon, wither, warden, elder, total };
    })
    .filter(({ total }) => total > 0)
    .toSorted(byCount((row) => row.total));
  return who.top(rows, SLAYERS_LISTED).map((row) => ({
    player: who.player(row),
    dragon: row.dragon,
    wither: row.wither,
    warden: row.warden,
    elder: row.elder,
  }));
}

export function queryMobs(db: Database): MobsResponse {
  const who = people(db);
  const events = combat(db);
  const kills = countedPlayers(
    events.flatMap((event) =>
      event.kind === "pve_kill" && event.killerUuid !== null
        ? [{ ...event, uuid: event.killerUuid }]
        : [],
    ),
  );
  const deaths = countedPlayers(
    events.flatMap((event) =>
      event.kind !== "pve_kill" && event.victimUuid !== null
        ? [{ ...event, uuid: event.victimUuid }]
        : [],
    ),
  );
  const slain = mobCounts(kills);
  const causes = new Map(tally(deaths.map((death) => cause(death))));
  const duels = deaths.filter(({ kind }) => kind === "pvp");
  return {
    slain: kills.length,
    deaths: deaths.length,
    piglins: kills.filter(({ mob }) => mob === PIGLIN).length,
    most: slain
      .filter(({ mob }) => mob !== PIGLIN.toLowerCase())
      .slice(0, MOBS_LISTED),
    deadliest: mobCounts(
      deaths.filter(({ kind }) => kind === "pve_death"),
    ).slice(0, MOBS_LISTED),
    bosses: bossSlayers(db),
    causes: DEATH_CAUSES.map((id) => ({
      cause: id,
      count: causes.get(id) ?? 0,
    }))
      .filter(({ count }) => count > 0)
      .toSorted((a, b) => b.count - a.count),
    weapons: tally(duels.map(({ weapon }) => weapon))
      .slice(0, WEAPONS_LISTED)
      .map(([weapon, count]) => ({ weapon: weapon.toLowerCase(), count })),
    fights: duels
      .flatMap((duel) => {
        const { killerUuid, killerName, victimUuid, victimName } = duel;
        if (killerUuid === null || victimUuid === null) return [];
        const sides = [
          { uuid: killerUuid, name: killerName ?? "" },
          { uuid: victimUuid, name: victimName ?? "" },
        ] as const;
        if (who.named(sides).length < sides.length) return [];
        return [
          {
            id: duel.id,
            at: duel.at,
            killer: who.player(sides[0]),
            victim: who.player(sides[1]),
            weapon: duel.weapon.toLowerCase(),
          },
        ];
      })
      .slice(0, FIGHTS_LISTED),
  };
}
