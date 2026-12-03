import { describe, expect, test } from "vitest";
import { DiscordAccountIdSchema } from "@scout-for-lol/data";
import {
  groupPeople,
  personOfPlayer,
  personOfViewer,
  personPuuids,
  type PersonRow,
} from "#src/lib/player-profile/people.ts";
import { testPuuid } from "#src/testing/test-ids.ts";

const VIEWER = DiscordAccountIdSchema.parse("300000000000000091");
const FRIEND = DiscordAccountIdSchema.parse("300000000000000092");

function row(
  id: number,
  discordId: typeof VIEWER | null,
  puuids: string[],
): PersonRow {
  return {
    id,
    discordId,
    accounts: puuids.map((name) => ({ puuid: testPuuid(name) })),
  };
}

const ids = (people: PersonRow[][]) =>
  people.map((members) => members.map((member) => member.id));

describe("groupPeople", () => {
  test("joins rows by a Discord link or a shared account, transitively, in id order", () => {
    const people = groupPeople([
      row(5, null, ["far"]),
      row(4, FRIEND, ["friend-b"]),
      row(3, null, ["near", "far"]),
      row(2, FRIEND, ["friend-a"]),
      row(1, null, ["near"]),
      row(6, null, []),
    ]);
    expect(ids(people)).toEqual([[1, 3, 5], [2, 4], [6]]);
  });

  test("keeps unconnected rows apart", () => {
    expect(
      ids(groupPeople([row(1, VIEWER, ["a"]), row(2, FRIEND, ["b"])])),
    ).toEqual([[1], [2]]);
  });

  test("names a row's person, the viewer's person, and each account once", () => {
    const people = groupPeople([
      row(1, VIEWER, ["main"]),
      row(2, null, ["main", "alt"]),
      row(3, FRIEND, ["friend"]),
    ]);
    const viewer = personOfViewer(people, VIEWER);
    expect(personOfPlayer(people, 2)).toBe(viewer);
    expect(viewer === undefined ? [] : personPuuids(viewer)).toEqual([
      testPuuid("main"),
      testPuuid("alt"),
    ]);
    expect(personOfPlayer(people, 99)).toBeUndefined();
    expect(
      personOfViewer(
        people,
        DiscordAccountIdSchema.parse("300000000000000099"),
      ),
    ).toBeUndefined();
  });
});
