import {
  comparePersonIds,
  type DiscordAccountId,
  type LeaguePuuid,
  type PersonId,
} from "@scout-for-lol/data";

/** What a Player row needs to be placed in a person. */
export type PersonRow = {
  id: PersonId;
  discordId: DiscordAccountId | null;
  accounts: readonly { puuid: LeaguePuuid }[];
};

/**
 * Who someone is, for every consumer page and for match access: one person
 * for each connected set of Player rows. A person tracked in two servers is
 * two Player rows, and one with two Riot accounts is one row with two
 * accounts; both collapse here, joined transitively by a shared Discord link
 * or a shared PUUID. Each person's rows are in id order, and the people are
 * in the order of their lowest row id.
 *
 * Group only rows already inside the viewer's scope: a row outside it must
 * never join two in-scope rows or lend them its accounts.
 */
export function groupPeople<Player extends PersonRow>(
  players: readonly Player[],
): Player[][] {
  const ordered = players.toSorted((left, right) =>
    comparePersonIds(left.id, right.id),
  );
  const parent = ordered.map((_, index) => index);
  const find = (index: number): number => {
    let root = index;
    while (parent[root] !== root) root = parent[root] ?? root;
    return root;
  };
  const owner = new Map<string, number>();
  for (const [index, player] of ordered.entries()) {
    const keys = [
      ...(player.discordId === null ? [] : [`discord:${player.discordId}`]),
      ...player.accounts.map((account) => `puuid:${account.puuid}`),
    ];
    for (const key of keys) {
      const first = owner.get(key);
      if (first === undefined) owner.set(key, index);
      else parent[find(index)] = find(first);
    }
  }
  const people = new Map<number, Player[]>();
  for (const [index, player] of ordered.entries()) {
    const root = find(index);
    people.set(root, [...(people.get(root) ?? []), player]);
  }
  return [...people.values()];
}

/** The person a Player row belongs to, or undefined when it is not in scope. */
export function personOfPlayer<Player extends PersonRow>(
  people: readonly Player[][],
  playerId: PersonId,
): Player[] | undefined {
  return people.find((members) =>
    members.some((member) => member.id === playerId),
  );
}

/** The viewer: the person any of whose rows is them. */
export function personOfViewer<
  Player extends PersonRow & { isViewer: boolean },
>(people: readonly Player[][]): Player[] | undefined {
  return people.find((members) => members.some((member) => member.isViewer));
}

/** Every account of a person once, in row id then account order. */
export function personPuuids(members: readonly PersonRow[]): LeaguePuuid[] {
  return [
    ...new Set(
      members.flatMap((member) =>
        member.accounts.map((account) => account.puuid),
      ),
    ),
  ];
}
