import { TRPCError } from "@trpc/server";
import type { LeaguePuuid } from "@scout-for-lol/data";
import { loadPeopleInScope } from "#src/lib/viewer/people-in-scope.ts";
import type { ViewerScope } from "#src/lib/viewer/scope.ts";
import { notFound } from "#src/lib/player-admin/shared.ts";
import { groupPeople, personOfPlayer } from "#src/lib/player-profile/people.ts";
import type { MatchOwner } from "#src/trpc/router/consumer/match-owner.ts";

/**
 * One side of the comparison: the person the requested player row belongs to.
 * A person tracked in several servers is several player rows, and one with
 * several Riot accounts is one row with several; every account is counted
 * once, under the requested row's id. The Match page opens a game on any of
 * them through that id, since it resolves the same person.
 */
export type ComparedPerson = MatchOwner & {
  id: number;
  alias: string;
  isYou: boolean;
  puuids: LeaguePuuid[];
};

/**
 * Resolve both players within the viewer's servers. A player outside them is
 * not found, exactly as on the player page; two rows of one person are not a
 * comparison.
 */
export async function resolveComparedPeople(input: {
  viewer: ViewerScope;
  leftId: number;
  rightId: number;
}): Promise<[ComparedPerson, ComparedPerson]> {
  const people = groupPeople(await loadPeopleInScope(input.viewer));
  const groupOf = (playerId: number) => {
    const members = personOfPlayer(people, playerId);
    const requested = members?.find((member) => member.id === playerId);
    if (members === undefined || requested === undefined) {
      throw notFound("Player was not found");
    }
    return { playerId, members, requested };
  };
  const left = groupOf(input.leftId);
  const right = groupOf(input.rightId);
  if (left.members === right.members) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: "Choose two different players.",
    });
  }
  const person = (side: typeof left): ComparedPerson => {
    const accounts = [
      ...new Map(
        side.members
          .flatMap((member) => member.accounts)
          .map((account) => [account.puuid, account] as const),
      ).values(),
    ];
    return {
      id: side.playerId,
      alias: side.requested.alias,
      accounts,
      puuids: accounts.map((account) => account.puuid),
      isYou: side.members.some((member) => member.isViewer),
    };
  };
  return [person(left), person(right)];
}
