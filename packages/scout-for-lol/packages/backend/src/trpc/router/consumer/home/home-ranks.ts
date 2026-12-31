import {
  comparePersonIds,
  wasPromoted,
  type LeaguePuuid,
  type PersonId,
  type Rank,
} from "@scout-for-lol/data";
import { loadLpChanges } from "#src/league/model/lp-changes.ts";
import { parseSnapshot } from "#src/trpc/router/consumer/match-lp-delta.ts";
import type { HomePerson } from "#src/trpc/router/consumer/home/home-people.ts";

/** One ranked game's change on a ladder, as `MatchRankHistory` captured it. */
export type RankMove = {
  puuid: LeaguePuuid;
  at: number;
  queue: "solo" | "flex";
  /** `null` where the snapshots state no difference (placements, a new season). */
  lpDelta: number | null;
  promotedTo: Rank | null;
};

/**
 * Every Solo/Duo and Flex rank change since `sinceMs` for these accounts. Read
 * from Postgres alone; nothing is estimated where a snapshot is missing.
 */
export async function readRankMoves(input: {
  puuids: readonly LeaguePuuid[];
  sinceMs: number;
}): Promise<RankMove[]> {
  const games = await loadLpChanges({
    puuids: input.puuids,
    queues: ["solo", "flex"],
    from: new Date(input.sinceMs),
  });
  return games.flatMap((game) => {
    const after = parseSnapshot(game.rankAfter);
    if (after === null) return [];
    if (game.queueType !== "solo" && game.queueType !== "flex") return [];
    const before = parseSnapshot(game.rankBefore);
    return [
      {
        puuid: game.puuid,
        at: game.playedAt.getTime(),
        queue: game.queueType,
        lpDelta: game.lpChange,
        promotedTo:
          before !== null && wasPromoted(before, after) ? after : null,
      },
    ];
  });
}

export type HomeClimber = {
  playerId: PersonId;
  alias: string;
  isYou: boolean;
  /** Solo/Duo LP gained over the week; only positive totals are listed. */
  lpDelta: number;
};

export const HOME_CLIMBERS = 3;

/**
 * Solo/Duo LP over the week, by person, biggest gain first. A person with two
 * accounts adds them up; a game with no stated difference adds nothing.
 */
export function buildClimbers(
  people: readonly HomePerson[],
  moves: readonly RankMove[],
): HomeClimber[] {
  const owner = new Map<LeaguePuuid, HomePerson>();
  for (const person of people) {
    for (const puuid of person.puuids) owner.set(puuid, person);
  }
  const totals = new Map<PersonId, number>();
  for (const move of moves) {
    const person = owner.get(move.puuid);
    if (
      person === undefined ||
      move.queue !== "solo" ||
      move.lpDelta === null
    ) {
      continue;
    }
    totals.set(
      person.playerId,
      (totals.get(person.playerId) ?? 0) + move.lpDelta,
    );
  }
  return people
    .flatMap((person) => {
      const lpDelta = totals.get(person.playerId) ?? 0;
      return lpDelta > 0
        ? [
            {
              playerId: person.playerId,
              alias: person.alias,
              isYou: person.isYou,
              lpDelta,
            },
          ]
        : [];
    })
    .toSorted(
      (left, right) =>
        right.lpDelta - left.lpDelta ||
        left.alias.toLowerCase().localeCompare(right.alias.toLowerCase()) ||
        comparePersonIds(left.playerId, right.playerId),
    )
    .slice(0, HOME_CLIMBERS);
}
