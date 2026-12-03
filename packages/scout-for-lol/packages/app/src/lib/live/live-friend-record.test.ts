import { describe, expect, test } from "vitest";
import { comparisonRow } from "#src/lib/champions/champion-fixtures.ts";
import {
  friendRecordLine,
  onlyLiveFriend,
} from "#src/lib/live/live-friend-record.ts";
import {
  liveGameFixture,
  twoFriendsFixture,
} from "#src/lib/live/live-fixtures.ts";

describe("friendRecordLine", () => {
  test("states the win rate over the games, then the lane over the same games", () => {
    expect(
      friendRecordLine(
        comparisonRow({
          games: 34,
          wins: 22,
          ahead15: { games: 34, ahead: 21 },
        }),
      ),
    ).toEqual({
      record: "Won 65% of 34 games.",
      lane: "Ahead at 15 minutes in 62% of them.",
    });
  });

  test("names the lane games when only some have a 15:00 checkpoint", () => {
    expect(
      friendRecordLine(
        comparisonRow({
          games: 34,
          wins: 22,
          ahead15: { games: 30, ahead: 18 },
        }),
      )?.lane,
    ).toBe("Ahead at 15 minutes in 60% of 30 games.");
  });

  test("leaves the lane out while the lake has no lane data or no game has a checkpoint", () => {
    for (const ahead15 of [null, { games: 0, ahead: 0 }]) {
      expect(
        friendRecordLine(comparisonRow({ games: 1, wins: 1, ahead15 })),
      ).toEqual({ record: "Won 100% of 1 game." });
    }
  });

  test("is nothing without a row for the friend", () => {
    expect(friendRecordLine(undefined)).toBeUndefined();
  });
});

describe("onlyLiveFriend", () => {
  test("is the friend of a lobby with exactly one", () => {
    expect(onlyLiveFriend(liveGameFixture())?.friend?.alias).toBe(
      "RiverQuartz",
    );
  });

  test("is nobody for a lobby with two friends, or no lobby yet", () => {
    expect(onlyLiveFriend(twoFriendsFixture())).toBeUndefined();
    expect(onlyLiveFriend(undefined)).toBeUndefined();
  });
});
