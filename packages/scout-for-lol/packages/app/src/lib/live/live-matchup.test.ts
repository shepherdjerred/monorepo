import { describe, expect, test } from "vitest";
import {
  liveGameFixture,
  twoFriendsFixture,
} from "#src/lib/live/live-fixtures.ts";
import {
  liveLaneLine,
  liveMatchupOf,
  liveMatchupTip,
} from "#src/lib/live/live-matchup.ts";
import { matchupFixture } from "#src/lib/matchup/matchup-fixtures.ts";
import { tipsFileFor } from "#src/lib/tips/tips-fixtures.ts";

describe("liveMatchupOf", () => {
  test("is the friend's champion against the player in their lane", () => {
    expect(liveMatchupOf(liveGameFixture())).toEqual({
      champion: { championId: 103, key: "Ahri", name: "Ahri" },
      opponent: { championId: 134, key: "Syndra", name: "Syndra" },
      lane: "middle",
    });
  });

  test("with two friends it is the first in lobby order", () => {
    expect(liveMatchupOf(twoFriendsFixture())?.lane).toBe("top");
  });

  test("a friend whose lane the lobby could not tell has no matchup", () => {
    const game = liveGameFixture();
    const unplaced = {
      ...game,
      participants: game.participants.map((participant) => ({
        ...participant,
        lane: participant.friend === null ? participant.lane : null,
      })),
    };
    expect(liveMatchupOf(unplaced)).toBeUndefined();
  });

  test("a lane with two players facing the friend has no matchup", () => {
    const game = liveGameFixture();
    const crowded = {
      ...game,
      participants: game.participants.map((participant) =>
        participant.teamId === 200 && participant.lane === "adc"
          ? { ...participant, lane: "middle" }
          : participant,
      ),
    };
    expect(liveMatchupOf(crowded)).toBeUndefined();
  });
});

describe("liveMatchupTip", () => {
  const game = liveGameFixture();
  const matchup = liveMatchupOf(game);
  if (matchup === undefined) throw new Error("The fixture has a matchup");

  test("is the first tip for playing the champion into the opponent", async () => {
    const tip = liveMatchupTip(matchup, await tipsFileFor("Ahri"));
    expect(tip?.text).toContain("Syndra");
  });

  test("a champion with no tips file has no tip, and no error", () => {
    expect(liveMatchupTip(matchup, undefined)).toBeUndefined();
  });

  test("a pair the file has no set for has no tip", async () => {
    expect(
      liveMatchupTip(
        { ...matchup, lane: "support" },
        await tipsFileFor("Ahri"),
      ),
    ).toBeUndefined();
  });

  test("never the tips judged wrong and hidden", async () => {
    const file = await tipsFileFor("Ahri");
    if (file === undefined) throw new Error("Ahri has a tips file");
    const hiddenFirst = {
      ...file,
      matchups: file.matchups.map((set) =>
        set.opponent === "Syndra"
          ? {
              ...set,
              tips: set.tips.map((tip, index) =>
                index === 0 ? { ...tip, hidden: true as const } : tip,
              ),
            }
          : set,
      ),
    };
    const set = file.matchups.find(
      (candidate) => candidate.opponent === "Syndra",
    );
    expect(liveMatchupTip(matchup, hiddenFirst)?.id).toBe(set?.tips[1]?.id);
  });
});

describe("liveLaneLine", () => {
  test("is the viewer's own record and how often they were ahead", () => {
    expect(liveLaneLine(matchupFixture())).toEqual({
      lead: "You've won 1 of 5",
      sub: "Ahead at 15 minutes in 1 of 5.",
    });
  });

  test("falls back to the friends' record when the viewer has not played it", () => {
    const line = liveLaneLine(
      matchupFixture({
        you: { games: 0, wins: 0, ahead15: { games: 0, ahead: 0 } },
      }),
    );
    expect(line?.lead).toBe("Friends have won 3 of 8");
  });

  test("with no games in the matchup there is no line", () => {
    const none = { games: 0, wins: 0, ahead15: { games: 0, ahead: 0 } };
    expect(
      liveLaneLine(matchupFixture({ you: none, friends: none })),
    ).toBeUndefined();
  });

  test("without a 15 minute frame it is the record alone", () => {
    const line = liveLaneLine(
      matchupFixture({
        you: { games: 5, wins: 1, ahead15: { games: 0, ahead: 0 } },
      }),
    );
    expect(line).toEqual({ lead: "You've won 1 of 5" });
  });

  test("while the lake has no lane results, or the read has not answered, there is no line", () => {
    expect(
      liveLaneLine({ status: "unavailable", reason: "lane-data" }),
    ).toBeUndefined();
    expect(liveLaneLine(undefined)).toBeUndefined();
  });
});
