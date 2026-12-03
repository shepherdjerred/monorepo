import { describe, expect, test } from "vitest";
import {
  EMPTY_META_READER,
  fixtureMetaReader,
} from "#src/meta/meta-test-fixture.ts";
import { getPublicMatchup } from "#src/trpc/router/consumer/champion-matchup/get-public-matchup.ts";

/** Ahri (2) has 80 games against Annie (3) in MIDDLE in the meta fixture, 50 won. */
const AHRI_INTO_ANNIE = {
  championId: 2,
  opponentChampionId: 3,
  lane: "middle",
} as const;

describe("getPublicMatchup", () => {
  test("states the win rate with its games, patch, queue and bracket", async () => {
    const result = await getPublicMatchup(fixtureMetaReader(), AHRI_INTO_ANNIE);
    if (result.status !== "available") throw new Error("expected a figure");
    expect(result).toMatchObject({
      games: 80,
      wins: 50,
      context: { patch: "16.3", queue: "ranked_solo", bracket: "all" },
    });
    expect(result.winRate.value).toBeCloseTo(50 / 80);
    // The likely range comes with the figure.
    expect(result.winRate.lower).toBeLessThan(result.winRate.value);
    expect(result.winRate.upper).toBeGreaterThan(result.winRate.value);
  });

  test("is unavailable for a lane the pair was not played in", async () => {
    expect(
      await getPublicMatchup(fixtureMetaReader(), {
        ...AHRI_INTO_ANNIE,
        lane: "top",
      }),
    ).toEqual({ status: "unavailable" });
  });

  test("is unavailable for a pair the build does not list, or a champion it does not know", async () => {
    expect(
      await getPublicMatchup(fixtureMetaReader(), {
        ...AHRI_INTO_ANNIE,
        opponentChampionId: 1,
      }),
    ).toEqual({ status: "unavailable" });
    expect(
      await getPublicMatchup(fixtureMetaReader(), {
        ...AHRI_INTO_ANNIE,
        opponentChampionId: 999,
      }),
    ).toEqual({ status: "unavailable" });
  });

  test("is unavailable while nothing is published", async () => {
    expect(await getPublicMatchup(EMPTY_META_READER, AHRI_INTO_ANNIE)).toEqual({
      status: "unavailable",
    });
  });
});
