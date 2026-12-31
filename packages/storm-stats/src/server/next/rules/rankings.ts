import {
  isAnalyticsExcludedUuid,
  isCitizensNpcUuid,
} from "@shepherdjerred/storm-stats/server/hygiene.ts";
import { knownPlayerName } from "@shepherdjerred/storm-stats/shared/player-name.ts";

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

/**
 * A ranking's top `limit`. Pass every row, best first, without an SQL `LIMIT`:
 * unnamed players are dropped before the cut, so positions have no gaps.
 */
export function topPlayers<
  T extends { readonly uuid: string; readonly name: string },
>(rows: readonly T[], limit: number): T[] {
  return countedPlayers(rows)
    .filter(({ uuid, name }) => knownPlayerName(name, uuid) !== null)
    .slice(0, limit);
}
