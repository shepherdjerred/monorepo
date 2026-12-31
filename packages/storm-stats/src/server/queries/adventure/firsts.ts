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
import {
  firstColosseumClear,
  firstForges,
} from "@shepherdjerred/storm-stats/server/queries/overview/events-log.ts";
import { playerLookup } from "@shepherdjerred/storm-stats/server/queries/overview/people.ts";
import { people } from "./people.ts";
import { TOP_TIER } from "./shards.ts";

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

function shardFirsts(db: Database): First[] {
  const firsts = firstForges(db);
  const playerOf = playerLookup(db);
  return Array.from({ length: TOP_TIER }, (_, index) => index + 1).flatMap(
    (tier): First[] => {
      const first = firsts.get(tier);
      if (first === undefined) {
        return [...firsts.keys()].some((forged) => forged > tier)
          ? []
          : [{ kind: "shard", tier, claim: null }];
      }
      const player = playerOf(first.uuid);
      if (player === null) return [];
      const item = first.material.toLowerCase();
      const day = toPacificDay(first.at);
      return [{ kind: "shard", tier, claim: { item, player, day } }];
    },
  );
}

/** The same clear the Overview lists. */
function colosseumFirst(db: Database): First[] {
  const clear = firstColosseumClear(db, playerLookup(db));
  if (clear === undefined) return [{ kind: "colosseum", claim: null }];
  if (clear === null) return [];
  const { at, player, others } = clear;
  return [
    { kind: "colosseum", claim: { player, others, day: toPacificDay(at) } },
  ];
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
    ...shardFirsts(db),
    ...colosseumFirst(db),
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
