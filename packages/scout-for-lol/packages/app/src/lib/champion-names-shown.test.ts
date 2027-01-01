import { describe, expect, test } from "vitest";
import { championRows } from "#src/lib/compare/compare.ts";
import { compareFixture } from "#src/lib/compare/compare-fixtures.ts";
import { homeFixture } from "#src/lib/home/home-fixtures.ts";
import { feedLine } from "#src/lib/home/home-page.ts";
import { masterySentence } from "#src/lib/player/player-about.ts";
import { bestChampions, stickers } from "#src/lib/player/player-page.ts";
import {
  NOW_MS,
  matchId,
  playerSummary,
  poolEntry,
} from "#src/lib/player/player-fixtures.ts";
import { awardLines } from "#src/lib/server/server-page.ts";
import { serverFixture } from "#src/lib/server/server-fixtures.ts";

/**
 * Match data names a champion by Riot's key ("TwistedFate", "MonkeyKing").
 * The words on a page use the champion's name.
 */
const NAMES = [
  ["TwistedFate", "Twisted Fate"],
  ["MissFortune", "Miss Fortune"],
  ["MonkeyKing", "Wukong"],
  ["Nunu", "Nunu & Willump"],
  ["Chogath", "Cho'Gath"],
] as const;

describe.each(NAMES)("the champion %s reads as %s", (key, name) => {
  test("in the Home feed", () => {
    const lines = homeFixture().feed.flatMap((item) =>
      item.kind === "game" || item.kind === "pentakill"
        ? [
            feedLine(
              { ...item, championName: key },
              homeFixture().feed[0]?.at ?? 0,
            ),
          ]
        : [],
    );
    expect(lines.length).toBeGreaterThan(1);
    for (const line of lines) expect(line.rest).toContain(`as ${name}`);
  });

  test("on a player's page", () => {
    const summary = playerSummary({
      championPool: [poolEntry({ championName: key })],
    });
    expect(bestChampions(summary).map((champion) => champion.name)).toEqual([
      name,
    ]);
    const latest = {
      matchId: matchId(1),
      gameCreationMs: NOW_MS,
      gameDurationSeconds: 1800,
      championId: 4,
      championName: key,
      teamPosition: "MIDDLE",
      win: true,
      kills: 10,
      deaths: 2,
      assists: 5,
      largestMultiKill: 5,
      queue: "solo",
      queueId: 420,
      placement: null,
      leaguePointsDelta: null,
    };
    const [sticker] = stickers({
      ...summary,
      highlights: {
        ...summary.highlights,
        latestGame: latest,
      },
    });
    expect(sticker?.title).toBe(`Penta kill as ${name}`);
  });

  test("on the Compare page", () => {
    const data = compareFixture();
    const rows = championRows({
      ...data,
      champions: data.champions.map((champion) => ({
        ...champion,
        championName: key,
      })),
    });
    expect(rows[0]?.name).toBe(name);
  });

  test("in a server's play of the week", () => {
    const awards = serverFixture().awards;
    const play = awards.playOfTheWeek;
    if (play === null) throw new Error("The fixture has no play of the week");
    const lines = awardLines({
      ...awards,
      playOfTheWeek: { ...play, championName: key },
    });
    expect(lines.map((line) => line.detail).join(" ")).toContain(`as ${name}`);
  });
});

test("the mastery sentence names the champion", () => {
  const [account] = playerSummary().accounts;
  if (account === undefined) throw new Error("The fixture has no account");
  const sentence = masterySentence([
    {
      ...account,
      mastery: {
        fetchedAt: new Date(NOW_MS).toISOString(),
        freshness: "fresh",
        champions: [
          {
            championId: 62,
            championName: "MonkeyKing",
            level: 12,
            points: 412_000,
            lastPlayedAt: new Date(NOW_MS).toISOString(),
          },
        ],
      },
    },
  ]);
  expect(sentence).toContain("Wukong is the highest");
});
