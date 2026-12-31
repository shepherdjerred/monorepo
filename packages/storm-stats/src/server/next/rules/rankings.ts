import type { Database } from "bun:sqlite";
import {
  isAnalyticsExcludedUuid,
  isCitizensNpcUuid,
} from "@shepherdjerred/storm-stats/server/hygiene.ts";
import { knownPlayerName } from "@shepherdjerred/storm-stats/shared/player-name.ts";
import { playedSinceRecordsBegan } from "./records-began.ts";

/**
 * The rows a server-wide total counts: every person, named or not. NPCs and
 * accounts excluded from analytics are dropped.
 */
export function countedPlayers<T extends { readonly uuid: string }>(
  rows: readonly T[],
): T[] {
  return rows.filter(
    ({ uuid }) => !isCitizensNpcUuid(uuid) && !isAnalyticsExcludedUuid(uuid),
  );
}

type NamedRow = { readonly uuid: string; readonly name: string };

/**
 * The counted rows with a known name. This is for what isn't a ranking, such as
 * one match's saved scoreboard or a player's own page: it keeps people who
 * haven't played since records began.
 */
export function namedPlayers<T extends NamedRow>(rows: readonly T[]): T[] {
  return countedPlayers(rows).filter(
    ({ uuid, name }) => knownPlayerName(name, uuid) !== null,
  );
}

/**
 * A ranking's or player list's top `limit`: named people who have played since
 * records began. Pass every row, best first, without an SQL `LIMIT`: the others
 * are dropped before the cut, so positions have no gaps.
 */
export function topPlayers<T extends NamedRow>(
  db: Database,
  rows: readonly T[],
  limit: number,
): T[] {
  const played = db.query<{ played: number }, [string]>(
    `SELECT ${playedSinceRecordsBegan("?1")} AS played`,
  );
  const top: T[] = [];
  for (const row of namedPlayers(rows)) {
    if (top.length >= limit) break;
    if (played.get(row.uuid)?.played === 1) top.push(row);
  }
  return top;
}
