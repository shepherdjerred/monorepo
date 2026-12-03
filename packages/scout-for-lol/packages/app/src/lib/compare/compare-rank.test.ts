import type { Rank } from "@scout-for-lol/data";
import { describe, expect, test } from "vitest";
import {
  rankHeadline,
  rankLpLine,
  rankTrack,
  type RankedSide,
} from "#src/lib/compare/compare-rank.ts";

function side(
  name: string,
  tier: Rank["tier"],
  division: Rank["division"],
  lp: number,
): RankedSide {
  return {
    name,
    isYou: false,
    rank: { tier, division, lp, wins: 10, losses: 10 },
  };
}

function you(
  name: string,
  tier: Rank["tier"],
  division: Rank["division"],
  lp: number,
): RankedSide {
  return { ...side(name, tier, division, lp), isYou: true };
}

describe("rankHeadline", () => {
  test("counts divisions, whatever the LP", () => {
    expect(
      rankHeadline(
        side("Northstar", "emerald", 2, 64),
        side("RiverQuartz", "emerald", 1, 22),
      ),
    ).toBe("RiverQuartz is one division ahead");
    expect(
      rankHeadline(
        side("Northstar", "gold", 4, 0),
        side("RiverQuartz", "gold", 1, 0),
      ),
    ).toBe("RiverQuartz is three divisions ahead");
  });

  test("counts across a tier boundary", () => {
    expect(
      rankHeadline(
        side("Northstar", "platinum", 1, 50),
        side("RiverQuartz", "emerald", 4, 10),
      ),
    ).toBe("RiverQuartz is one division ahead");
  });

  test("speaks to the viewer", () => {
    expect(
      rankHeadline(
        you("Northstar", "diamond", 3, 0),
        side("RiverQuartz", "emerald", 1, 22),
      ),
    ).toBe("You are two divisions ahead");
  });

  test("falls back to LP within a division", () => {
    expect(
      rankHeadline(
        side("Northstar", "emerald", 2, 64),
        side("RiverQuartz", "emerald", 2, 22),
      ),
    ).toBe("Northstar is 42 LP ahead");
  });

  test("calls identical ranks level", () => {
    expect(
      rankHeadline(
        side("Northstar", "emerald", 2, 64),
        side("RiverQuartz", "emerald", 2, 64),
      ),
    ).toBe("Level at Emerald II, 64 LP");
  });

  test("compares Master and above by LP, and across tiers by the better rank", () => {
    expect(
      rankHeadline(
        side("Northstar", "master", 1, 120),
        side("RiverQuartz", "master", 1, 310),
      ),
    ).toBe("RiverQuartz is 190 LP ahead");
    expect(
      rankHeadline(
        side("Northstar", "diamond", 1, 50),
        side("RiverQuartz", "grandmaster", 1, 10),
      ),
    ).toBe("RiverQuartz is ahead at Grandmaster");
  });
});

describe("rankLpLine", () => {
  test("gives the LP between two divisions", () => {
    expect(
      rankLpLine(
        side("Northstar", "emerald", 2, 64),
        side("RiverQuartz", "emerald", 1, 22),
      ),
    ).toBe("RiverQuartz is 58 LP ahead");
  });

  test("falls back to the headline where LP does not span the ladder", () => {
    expect(
      rankLpLine(
        side("Northstar", "diamond", 1, 50),
        side("RiverQuartz", "grandmaster", 1, 10),
      ),
    ).toBe("RiverQuartz is ahead at Grandmaster");
  });
});

describe("rankTrack", () => {
  test("lays the divisions between the two out end to end", () => {
    const track = rankTrack(
      side("Northstar", "emerald", 3, 50),
      side("RiverQuartz", "emerald", 1, 0),
    );
    expect(track?.divisions).toEqual([
      "Emerald III",
      "Emerald II",
      "Emerald I",
    ]);
    expect(track?.ticks.map((tick) => Math.round(tick))).toEqual([33, 67]);
    expect(track?.pins.map((pin) => Math.round(pin.percent))).toEqual([17, 67]);
  });

  test("puts two people in one division on one stretch", () => {
    const track = rankTrack(
      side("Northstar", "gold", 2, 10),
      side("RiverQuartz", "gold", 2, 90),
    );
    expect(track?.divisions).toEqual(["Gold II"]);
    expect(track?.ticks).toEqual([]);
    expect(track?.gap).toEqual({ from: 10, width: 80 });
  });

  test("is not drawn at Master, or more than four divisions apart", () => {
    expect(
      rankTrack(
        side("Northstar", "master", 1, 10),
        side("RiverQuartz", "emerald", 1, 10),
      ),
    ).toBeUndefined();
    expect(
      rankTrack(
        side("Northstar", "bronze", 4, 10),
        side("RiverQuartz", "emerald", 1, 10),
      ),
    ).toBeUndefined();
  });
});
