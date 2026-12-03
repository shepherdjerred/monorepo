import { describe, expect, test } from "vitest";
import {
  publicHero,
  type PublicMatchupData,
} from "#src/lib/matchup/public-matchup.ts";

const NAMES = { champion: "Ahri", opponent: "Syndra" };

function publicMatchup(
  winRate: { value: number; lower: number; upper: number },
  games = 1050,
): PublicMatchupData {
  return {
    status: "available",
    games,
    wins: Math.round(games * winRate.value),
    winRate,
    context: { patch: "16.23", queue: "ranked_solo", bracket: "high" },
  };
}

describe("publicHero", () => {
  test("names the edge, the win rate with its games and the window behind it", () => {
    expect(
      publicHero(
        publicMatchup({ value: 0.478, lower: 0.448, upper: 0.489 }),
        NAMES,
        "middle",
      ),
    ).toEqual({
      lead: "Syndra has the edge.",
      sub: "Ahri wins 47.8% of 1,050 games against Syndra.",
      context: "Mid lane, on patch 16.23, Ranked Solo/Duo, Emerald to Diamond.",
    });
  });

  test("gives the edge to the champion when the interval is wholly above 50%", () => {
    expect(
      publicHero(
        publicMatchup({ value: 0.55, lower: 0.52, upper: 0.58 }),
        NAMES,
        "middle",
      )?.lead,
    ).toBe("Ahri has the edge.");
  });

  test("names no edge when the interval spans 50%", () => {
    expect(
      publicHero(
        publicMatchup({ value: 0.51, lower: 0.46, upper: 0.56 }, 120),
        NAMES,
        "middle",
      ),
    ).toMatchObject({
      lead: "Neither side has the edge.",
      sub: "Ahri wins 51.0% of 120 games against Syndra.",
    });
  });

  test("names the lane it was read for", () => {
    const hero = publicHero(
      publicMatchup({ value: 0.5, lower: 0.4, upper: 0.6 }),
      NAMES,
      "adc",
    );
    expect(hero?.context).toMatch(/^ADC lane, on patch/);
  });

  test("is nothing while the public meta holds no figure for the pair, or while it loads", () => {
    expect(
      publicHero({ status: "unavailable" }, NAMES, "middle"),
    ).toBeUndefined();
    expect(publicHero(undefined, NAMES, "middle")).toBeUndefined();
  });
});
