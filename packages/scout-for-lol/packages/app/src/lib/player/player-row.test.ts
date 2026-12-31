import { describe, expect, test } from "vitest";
import { matchingPlayers, playerRowLine } from "#src/lib/player/player-row.ts";

const channels = [
  { id: "1", name: "match-reports" },
  { id: "2", name: "ranked-only" },
];
const all = { canReadAccounts: true, canReadSubscriptions: true, channels };

describe("playerRowLine", () => {
  test("names the accounts and channels", () => {
    expect(
      playerRowLine(
        { alias: "RiverQuartz", accountCount: 2, channelIds: ["1", "2"] },
        all,
      ),
    ).toBe("2 Riot accounts. #match-reports and #ranked-only.");
  });

  test("says when there is nothing", () => {
    expect(
      playerRowLine({ alias: "Vesper", accountCount: 0, channelIds: [] }, all),
    ).toBe("No Riot account. Not posting anywhere.");
  });

  test("leaves out what may not be read, and counts unnamed channels", () => {
    const player = { alias: "Vesper", accountCount: 0, channelIds: ["1"] };
    expect(
      playerRowLine(player, {
        ...all,
        canReadAccounts: false,
        channels: undefined,
      }),
    ).toBe("1 channel.");
    expect(
      playerRowLine(player, {
        ...all,
        canReadAccounts: false,
        canReadSubscriptions: false,
      }),
    ).toBeUndefined();
  });
});

test("search matches any part of a name, whatever its case", () => {
  const players = [{ alias: "RiverQuartz" }, { alias: "Northstar" }];
  expect(matchingPlayers(players, " quartz ")).toEqual([players[0]]);
  expect(matchingPlayers(players, "")).toEqual(players);
});
