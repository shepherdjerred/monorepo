import type { Database } from "bun:sqlite";
import { rankedBoard } from "@shepherdjerred/storm-stats/server/queries/leaderboards/board.ts";
import {
  RECORD_IDS,
  type AdventureRecord,
} from "@shepherdjerred/storm-stats/shared/next/adventure.ts";
import { people } from "./people.ts";

/** First place on each of these Leaderboards boards. */
export function queryRecords(db: Database, now: Date): AdventureRecord[] {
  const who = people(db);
  return RECORD_IDS.flatMap((id) => {
    // Only the skills board reads the skill, and no record is on it.
    const [leader] = who.top(rankedBoard(db, now, id, "mining"), 1);
    return leader === undefined
      ? []
      : [{ id, value: leader.value, player: who.player(leader) }];
  });
}
