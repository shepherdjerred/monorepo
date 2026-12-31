import type { Database } from "bun:sqlite";
import { countedPlayers } from "@shepherdjerred/storm-stats/server/next/rules/rankings.ts";
import { sinceStatsStart } from "@shepherdjerred/storm-stats/server/next/rules/since-2026.ts";
import { parseNumberRecordJson } from "@shepherdjerred/storm-stats/server/schema.ts";
import { toPacificDay } from "@shepherdjerred/storm-stats/server/time.ts";
import { MAX_TRACK_LEVEL } from "@shepherdjerred/storm-stats/shared/contract.ts";
import type {
  AdventurePlayer,
  First,
} from "@shepherdjerred/storm-stats/shared/next/adventure.ts";
import { byCount, people } from "./people.ts";
import { TOP_TIER, shardAttempts } from "./shards.ts";

/** The last level a skill has a mark for. */
const MASTERY_LEVEL = 1000;

type People = ReturnType<typeof people>;
type Dated = { at: string; uuid: string; name: string };

/**
 * A first that someone holds, or nothing at all: when the one who did it may
 * not be named, it is not credited to whoever came second.
 */
function held<Claim extends object>(
  who: People,
  row: Dated,
  extra: Claim,
): (Claim & { player: AdventurePlayer; day: string }) | null {
  const player = who.one(row);
  return player === null
    ? null
    : { ...extra, player, day: toPacificDay(row.at) };
}

function shardFirsts(db: Database, who: People): First[] {
  const forged = shardAttempts(db).filter(
    ({ outcome }) => outcome === "upgraded",
  );
  return Array.from({ length: TOP_TIER }, (_, index) => index + 1).flatMap(
    (tier): First[] => {
      const first = forged.find((forge) => forge.tier === tier);
      if (first === undefined) {
        return forged.some((forge) => forge.tier > tier)
          ? []
          : [{ kind: "shard", tier, claim: null }];
      }
      const claim = held(who, first, { item: first.item.toLowerCase() });
      return claim === null ? [] : [{ kind: "shard", tier, claim }];
    },
  );
}

function colosseumFirst(db: Database, who: People): First[] {
  // Survival runs share `arena_id` and are not clears.
  const run = db
    .query<{ id: string; at: string }, []>(
      `SELECT run_id AS id, ended_at AS at FROM arena_runs
       WHERE mode = 'classic' AND arena_id = 'colosseum' AND victory = 1
         AND ${sinceStatsStart("ended_at")}
       ORDER BY ended_at, run_id LIMIT 1`,
    )
    .get();
  if (run === null) return [{ kind: "colosseum", claim: null }];
  const team = countedPlayers(
    db
      .query<{ uuid: string; name: string; kills: number }, [string]>(
        `SELECT player_uuid AS uuid, player_name AS name, kills
         FROM arena_run_players WHERE run_id = ?`,
      )
      .all(run.id),
  ).toSorted(byCount((member) => member.kills));
  const [lead] = team;
  if (lead === undefined) return [];
  const claim = held(who, { ...lead, at: run.at }, { others: team.length - 1 });
  return claim === null ? [] : [{ kind: "colosseum", claim }];
}

/** The earliest counted advancement whose key matches. */
function firstAdvancement(db: Database, like: string) {
  return countedPlayers(
    db
      .query<Dated & { key: string }, [string]>(
        `SELECT occurred_at AS at, player_uuid AS uuid, player_name AS name,
                advancement_key AS key
         FROM advancement_events
         WHERE advancement_key LIKE ? AND ${sinceStatsStart("occurred_at")}
         ORDER BY occurred_at, event_id`,
      )
      .all(like),
  )[0];
}

/** The highest level anyone has in any skill or track. */
function highest(db: Database, column: "skills_json" | "tracks_json"): number {
  const rows = countedPlayers(
    db
      .query<{ uuid: string; levels: string }, []>(
        `SELECT player_uuid AS uuid, ${column} AS levels FROM player_gameplay`,
      )
      .all(),
  );
  return Math.max(
    0,
    ...rows.flatMap((row) => Object.values(parseNumberRecordJson(row.levels))),
  );
}

/** The part of a key before its level: `.../c_skills/swords/1000`. */
function subject(key: string): string {
  return key.split("/").at(-2) ?? key;
}

function skillFirst(db: Database, who: People): First[] {
  const first = firstAdvancement(
    db,
    `thestorm:c_skills/%/${String(MASTERY_LEVEL)}`,
  );
  // Someone got there before unlocks were recorded: nobody can say who.
  if (first === undefined) {
    return highest(db, "skills_json") >= MASTERY_LEVEL
      ? []
      : [{ kind: "skill", claim: null }];
  }
  const claim = held(who, first, { skill: subject(first.key) });
  return claim === null ? [] : [{ kind: "skill", claim }];
}

function trackFirst(db: Database, who: People): First[] {
  const first = firstAdvancement(
    db,
    `thestorm:b_tracks/%/${String(MAX_TRACK_LEVEL)}`,
  );
  const best = highest(db, "tracks_json");
  if (first === undefined) {
    return best >= MAX_TRACK_LEVEL
      ? []
      : [{ kind: "track", claim: null, best }];
  }
  const claim = held(who, first, { track: subject(first.key) });
  return claim === null ? [] : [{ kind: "track", claim, best }];
}

function elderFirst(db: Database, who: People): First[] {
  const [first] = countedPlayers(
    db
      .query<Dated, []>(
        `SELECT occurred_at AS at, killer_uuid AS uuid, killer_name AS name
         FROM combat_events
         WHERE combat_kind = 'pve_kill' AND mob_type = 'ELDER_GUARDIAN'
           AND killer_uuid IS NOT NULL AND ${sinceStatsStart("occurred_at")}
         ORDER BY occurred_at, event_id`,
      )
      .all(),
  );
  if (first !== undefined) {
    const claim = held(who, first, {});
    return claim === null ? [] : [{ kind: "elder", claim }];
  }
  // Minecraft's own count has no date, but it can say one was slain.
  const slain = countedPlayers(
    db
      .query<{ uuid: string; bosses: string }, []>(
        `SELECT player_uuid AS uuid, bosses_slain_json AS bosses
         FROM player_vanilla_stats`,
      )
      .all(),
  ).some(
    (row) => (parseNumberRecordJson(row.bosses)["elder_guardian"] ?? 0) > 0,
  );
  return slain ? [] : [{ kind: "elder", claim: null }];
}

export function queryFirsts(db: Database): First[] {
  const who = people(db);
  const firsts = [
    ...shardFirsts(db, who),
    ...colosseumFirst(db, who),
    ...skillFirst(db, who),
    ...elderFirst(db, who),
    ...trackFirst(db, who),
  ];
  // Claimed ones lead. With nothing claimed, there is nothing to show.
  const claimed = firsts.filter(({ claim }) => claim !== null);
  return claimed.length === 0
    ? []
    : [...claimed, ...firsts.filter(({ claim }) => claim === null)];
}
