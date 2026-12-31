import type { Database } from "bun:sqlite";
import {
  queryQuesters,
  querySpells,
} from "@shepherdjerred/storm-stats/server/queries/adventure/casting.ts";
import { queryFirsts } from "@shepherdjerred/storm-stats/server/queries/adventure/firsts.ts";
import { queryMobs } from "@shepherdjerred/storm-stats/server/queries/adventure/mobs.ts";
import { queryRecords } from "@shepherdjerred/storm-stats/server/queries/adventure/records.ts";
import { queryShards } from "@shepherdjerred/storm-stats/server/queries/adventure/shards.ts";
import { queryUnlocks } from "@shepherdjerred/storm-stats/server/queries/adventure/unlocks.ts";
import { ADVENTURE_API } from "@shepherdjerred/storm-stats/shared/next/adventure.ts";
import type { NextRead } from "./read.ts";

function answer(
  path: NextRead["path"],
  body: (db: Database, now: Date) => object,
): NextRead {
  return {
    path,
    read: ({ db, now }) => ({ status: 200, body: body(db, now) }),
  };
}

export const adventureReads: readonly NextRead[] = [
  answer(ADVENTURE_API.firsts, (db) => ({ firsts: queryFirsts(db) })),
  answer(ADVENTURE_API.records, (db, now) => ({
    records: queryRecords(db, now),
  })),
  answer(ADVENTURE_API.unlocks, queryUnlocks),
  answer(ADVENTURE_API.shards, queryShards),
  answer(ADVENTURE_API.spells, querySpells),
  answer(ADVENTURE_API.quests, (db) => ({ rows: queryQuesters(db) })),
  answer(ADVENTURE_API.mobs, queryMobs),
];
