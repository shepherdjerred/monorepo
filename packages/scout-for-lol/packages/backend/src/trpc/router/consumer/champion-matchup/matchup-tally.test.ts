import { describe, expect, test } from "vitest";
import { testLaneResultRow } from "#src/testing/report-lake/test-lane-results.ts";
import {
  attributeMatchupGames,
  splitMatchupLane,
  tallyMatchupGames,
} from "#src/trpc/router/consumer/champion-matchup/matchup-tally.ts";
import type { ChampionPagePerson } from "#src/trpc/router/consumer/consumer-champion-people.ts";
import { testGuildId, testPuuid } from "#src/testing/test-ids.ts";

const main = testPuuid("tally-main");
const alt = testPuuid("tally-alt");
const friend = testPuuid("tally-friend");

function person(
  playerId: number,
  isViewer: boolean,
  puuids: (typeof main)[],
): ChampionPagePerson {
  return {
    playerId,
    playerIds: [playerId],
    alias: `Player ${playerId.toString()}`,
    isViewer,
    guilds: [{ guildId: testGuildId("1"), name: "Server" }],
    puuids,
    playerIdByPuuid: new Map(puuids.map((puuid) => [puuid, playerId])),
  };
}

const people = [person(1, true, [main, alt]), person(2, false, [friend])];

describe("matchup tally", () => {
  test("counts ahead of the games that have a checkpoint, strictly", () => {
    const games = attributeMatchupGames(
      [
        testLaneResultRow({ matchId: 1, puuid: main, goldDiff: 300 }),
        testLaneResultRow({ matchId: 2, puuid: main, goldDiff: 0 }),
        testLaneResultRow({ matchId: 3, puuid: alt, goldDiff: -50 }),
        testLaneResultRow({
          matchId: 4,
          puuid: main,
          goldDiff: null,
          win: false,
        }),
      ],
      people,
    );
    expect(tallyMatchupGames(games)).toEqual({
      games: 4,
      wins: 3,
      // The game with no checkpoint is in the record, not the ahead figure.
      ahead15: { games: 3, ahead: 1 },
    });
  });

  test("splits wins by the standing at 15:00 for everyone, leaving out games with no checkpoint", () => {
    const games = attributeMatchupGames(
      [
        testLaneResultRow({ matchId: 1, puuid: main, goldDiff: 300 }),
        testLaneResultRow({ matchId: 2, puuid: friend, goldDiff: 10 }),
        testLaneResultRow({
          matchId: 3,
          puuid: main,
          goldDiff: 0,
          win: false,
        }),
        testLaneResultRow({
          matchId: 4,
          puuid: friend,
          goldDiff: -80,
          win: false,
        }),
        testLaneResultRow({ matchId: 5, puuid: main, goldDiff: null }),
      ],
      people,
    );
    expect(splitMatchupLane(games)).toEqual({
      ahead: { games: 2, wins: 2 },
      even: { games: 1, wins: 0 },
      behind: { games: 1, wins: 0 },
    });
  });

  test("counts a person's match once, however many accounts were in it", () => {
    const games = attributeMatchupGames(
      [
        testLaneResultRow({ matchId: 1, puuid: main, goldDiff: 100 }),
        testLaneResultRow({ matchId: 1, puuid: alt, goldDiff: 100 }),
        testLaneResultRow({ matchId: 1, puuid: friend, goldDiff: 100 }),
      ],
      people,
    );
    expect(games.map((game) => game.isViewer)).toEqual([true, false]);
  });

  test("gives an account tracked by the viewer and a friend to the viewer, whatever the order", () => {
    const row = testLaneResultRow({ matchId: 1, puuid: main, goldDiff: 100 });
    for (const shared of [
      [person(1, true, [main]), person(2, false, [main])],
      [person(2, false, [main]), person(1, true, [main])],
    ]) {
      expect(
        attributeMatchupGames([row], shared).map((game) => game.isViewer),
      ).toEqual([true]);
    }
  });

  test("names the player row that owns the account each game was played on", () => {
    const viewer = {
      ...person(1, true, [main]),
      playerIds: [1, 4],
      puuids: [main, alt],
      playerIdByPuuid: new Map([
        [main, 1],
        [alt, 4],
      ]),
    };
    const games = attributeMatchupGames(
      [
        testLaneResultRow({ matchId: 1, puuid: main, goldDiff: 100 }),
        testLaneResultRow({ matchId: 2, puuid: alt, goldDiff: 100 }),
      ],
      [viewer],
    );
    expect(games.map((game) => game.playerId)).toEqual([1, 4]);
  });

  test("rejects a row for an account nobody on the page owns", () => {
    expect(() =>
      attributeMatchupGames(
        [testLaneResultRow({ matchId: 1, puuid: null, goldDiff: 1 })],
        people,
      ),
    ).toThrow("unrequested player");
  });
});
