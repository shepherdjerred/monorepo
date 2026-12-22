import { describe, expect, test } from "vitest";
import type { SnapshotChampion } from "#src/lib/champion-meta/snapshot-v2-schema.ts";
import {
  allMatchupsModel,
  hasLaneColumn,
  matchupsModel,
  pickerOpponents,
} from "./matchups.ts";

type Opponent = SnapshotChampion["matchups"][number]["opponents"][number];

function rate(value: number, spread = 0.04) {
  return { value, lower: value - spread, upper: value + spread };
}

function opponent(
  id: number,
  name: string,
  winRate: number,
  extra: Partial<Opponent> = {},
): Opponent {
  return {
    id,
    name,
    slug: name.toLowerCase(),
    games: 200,
    wins: Math.round(200 * winRate),
    winRate: rate(winRate),
    ...extra,
  };
}

function lane(aheadRate: number, games = 40): Opponent["lane"] {
  return {
    games,
    ahead: Math.round(games * aheadRate),
    aheadRate: rate(aheadRate),
    share: rate(0.2),
    denominator: "matchup_games",
  };
}

describe("matchupsModel", () => {
  test("splits opponents by the side of 50% they are on", () => {
    const model = matchupsModel([
      opponent(1, "Yasuo", 0.54),
      opponent(2, "Syndra", 0.47),
      opponent(3, "Even", 0.5),
    ]);
    expect(model.wellAgainst.map((row) => row.name)).toEqual(["Yasuo"]);
    expect(model.hardAgainst.map((row) => row.name)).toEqual(["Syndra"]);
  });

  test("ranks on the edge of the interval nearest even, so a thin sample does not lead", () => {
    const thin = opponent(1, "Thin", 0.6, {
      winRate: { value: 0.6, lower: 0.46, upper: 0.74 },
    });
    const solid = opponent(2, "Solid", 0.55);
    expect(
      matchupsModel([thin, solid]).wellAgainst.map((row) => row.name),
    ).toEqual(["Solid", "Thin"]);
  });

  test("lists at most three a side", () => {
    const many = [1, 2, 3, 4, 5].map((id) =>
      opponent(id, `Champ${id.toString()}`, 0.5 + id * 0.01),
    );
    expect(matchupsModel(many).wellAgainst).toHaveLength(3);
  });

  test("notes a lane won with the game lost, and the reverse, only when both clear 50%", () => {
    const model = matchupsModel([
      opponent(1, "Garen", 0.489, { lane: lane(0.552) }),
      opponent(2, "Zed", 0.46, { lane: lane(0.44) }),
      opponent(3, "Orianna", 0.529, { lane: lane(0.45) }),
    ]);
    expect(model.hardAgainst.find((row) => row.name === "Garen")?.note).toBe(
      "Wins lane, loses the game",
    );
    expect(
      model.hardAgainst.find((row) => row.name === "Zed")?.note,
    ).toBeNull();
    expect(model.wellAgainst.find((row) => row.name === "Orianna")?.note).toBe(
      "Loses lane, wins the game",
    );
  });

  test("an opponent without lane data has no lane figure", () => {
    const [row] = matchupsModel([opponent(1, "Yasuo", 0.54)]).wellAgainst;
    expect(row?.lane).toBeNull();
    expect(row?.note).toBeNull();
  });

  test("percent figures are on the 0 to 100 scale", () => {
    const [row] = matchupsModel([
      opponent(1, "Yasuo", 0.542, { lane: lane(0.568, 230) }),
    ]).wellAgainst;
    expect(row?.winRate).toBeCloseTo(54.2);
    expect(row?.lane).toEqual({ aheadRate: expect.closeTo(56.8), games: 230 });
  });
});

describe("hasLaneColumn", () => {
  test("is absent when no listed opponent has lane data", () => {
    const { wellAgainst, hardAgainst } = matchupsModel([
      opponent(1, "Yasuo", 0.56),
      opponent(2, "Zed", 0.44),
    ]);
    expect(hasLaneColumn([{ rows: wellAgainst }, { rows: hardAgainst }])).toBe(
      false,
    );
  });

  test("is present when any row on either side has it", () => {
    const { wellAgainst, hardAgainst } = matchupsModel([
      opponent(1, "Yasuo", 0.56),
      opponent(2, "Zed", 0.44, { lane: lane(0.4) }),
    ]);
    expect(hasLaneColumn([{ rows: wellAgainst }, { rows: hardAgainst }])).toBe(
      true,
    );
  });
});

describe("allMatchupsModel", () => {
  test("keeps every opponent, placing exact 50% matchups on the favorable side", () => {
    const many = [
      opponent(1, "Akali", 0.58),
      opponent(2, "Yasuo", 0.54),
      opponent(3, "Fizz", 0.53),
      opponent(4, "Galio", 0.52),
      opponent(5, "Even", 0.5),
      opponent(6, "Syndra", 0.47),
      opponent(7, "Orianna", 0.44),
    ];
    const all = allMatchupsModel(many);
    expect(all.wellAgainst).toHaveLength(5);
    expect(all.wellAgainst.map((row) => row.name)).toContain("Even");
    expect(all.hardAgainst).toHaveLength(2);
  });
});

describe("pickerOpponents", () => {
  test("sorts opponents by games descending with matchup links and summary details", () => {
    const champion: Pick<SnapshotChampion, "slug" | "matchups"> = {
      slug: "ahri",
      matchups: [
        {
          role: "MIDDLE",
          opponents: [
            opponent(134, "Syndra", 0.472, { games: 72 }),
            opponent(84, "Akali", 0.584, { games: 89 }),
          ],
        },
      ],
    };

    const options = pickerOpponents(champion, "MIDDLE");
    expect(options).toEqual([
      {
        id: 84,
        name: "Akali",
        href: "/champions/ahri/middle/vs/akali/",
        detail: "58.4% · 89 games",
      },
      {
        id: 134,
        name: "Syndra",
        href: "/champions/ahri/middle/vs/syndra/",
        detail: "47.2% · 72 games",
      },
    ]);
  });
});
