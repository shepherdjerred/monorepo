import { describe, expect, test } from "vitest";
import {
  isTipsContractViolation,
  loadChampionTips,
  matchupTips,
  readChampionTips,
  TipsContractError,
} from "#src/lib/matchup/matchup-tips.ts";

async function sides() {
  return {
    champion: {
      key: "Ahri",
      name: "Ahri",
      file: await loadChampionTips("Ahri"),
    },
    opponent: { key: "Zed", name: "Zed", file: await loadChampionTips("Zed") },
  };
}

describe("loadChampionTips", () => {
  test("reads a champion's generated file", async () => {
    const file = await loadChampionTips("Ahri");
    expect(file?.champion).toBe("Ahri");
  });

  test("a champion with no file has no tips", async () => {
    expect(await loadChampionTips("Elise")).toBeUndefined();
  });
});

function schemaFailure(): unknown {
  try {
    readChampionTips("Ahri", {});
  } catch (error) {
    return error;
  }
  throw new Error("An empty tips file should not parse");
}

describe("readChampionTips", () => {
  test("a file that declares another champion is a broken contract", async () => {
    const ahri = await loadChampionTips("Ahri");
    expect(() => readChampionTips("Zed", ahri)).toThrow(TipsContractError);
    expect(() => readChampionTips("Zed", ahri)).toThrow(
      "Tips file Zed.json holds Ahri",
    );
  });

  test("a file that does not match its schema throws", () => {
    expect(() => readChampionTips("Ahri", { champion: "Ahri" })).toThrow();
  });

  test("only a broken file is a contract violation, not a failed download", () => {
    const failures = [new TipsContractError("x"), schemaFailure()];
    expect(failures.map((failure) => isTipsContractViolation(failure))).toEqual(
      [true, true],
    );
    expect(isTipsContractViolation(new TypeError("Failed to fetch"))).toBe(
      false,
    );
  });
});

describe("matchupTips", () => {
  test("gives the viewer's side and the other side closed", async () => {
    const tips = matchupTips({ ...(await sides()), lane: "middle" });
    expect(tips?.tips.length).toBeGreaterThan(0);
    expect(tips?.reverse?.label).toBe("Playing Zed into Ahri");
    expect(tips?.reverse?.champion).toBe("Zed");
    expect(tips?.reverse?.tips.length).toBeGreaterThan(0);
  });

  test("reading from the other side swaps them", async () => {
    const { champion, opponent } = await sides();
    const tips = matchupTips({
      champion: opponent,
      opponent: champion,
      lane: "middle",
    });
    expect(tips?.reverse?.label).toBe("Playing Ahri into Zed");
  });

  test("a lane the pair has no set in has no tips", async () => {
    expect(matchupTips({ ...(await sides()), lane: "top" })).toBeUndefined();
  });

  test("a pair with no files has no tips", () => {
    expect(
      matchupTips({
        champion: { key: "Ahri", name: "Ahri", file: undefined },
        opponent: { key: "Syndra", name: "Syndra", file: undefined },
        lane: "middle",
      }),
    ).toBeUndefined();
  });

  test("tips judged wrong and hidden stay off the page", async () => {
    const { champion, opponent } = await sides();
    const hidden = champion.file?.matchups
      .flatMap((set) => set.tips)
      .filter((tip) => tip.hidden === true);
    const tips = matchupTips({ champion, opponent, lane: "middle" });
    const shown = [...(tips?.tips ?? []), ...(tips?.reverse?.tips ?? [])];
    for (const tip of hidden ?? []) {
      expect(shown.map((candidate) => candidate.id)).not.toContain(tip.id);
    }
  });

  test("only the other side having tips still shows the closed row", async () => {
    const { champion, opponent } = await sides();
    const only = matchupTips({
      champion: { ...champion, file: undefined },
      opponent,
      lane: "middle",
    });
    expect(only?.tips).toEqual([]);
    expect(only?.reverse?.label).toBe("Playing Zed into Ahri");
  });
});
