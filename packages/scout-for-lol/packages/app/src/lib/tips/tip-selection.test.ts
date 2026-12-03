import { describe, expect, test } from "vitest";
import {
  generalTips,
  matchupTips,
  sideTips,
} from "#src/lib/tips/tip-selection.ts";
import { tipSide, tipsFileFor } from "#src/lib/tips/tips-fixtures.ts";

async function sides() {
  return {
    champion: await tipSide("Ahri"),
    opponent: await tipSide("Zed"),
  };
}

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
        champion: { key: "Elise", name: "Elise", file: undefined },
        opponent: { key: "Renata", name: "Renata", file: undefined },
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

describe("sideTips", () => {
  test("is the side's own set for the pair, and empty without one", async () => {
    const { champion, opponent } = await sides();
    expect(sideTips(champion, opponent, "middle").length).toBeGreaterThan(0);
    expect(sideTips(champion, opponent, "support")).toEqual([]);
    expect(
      sideTips({ ...champion, file: undefined }, opponent, "middle"),
    ).toEqual([]);
  });
});

describe("generalTips", () => {
  test("is the champion's advice for the lane, with its combos", async () => {
    const jax = await tipsFileFor("Jax");
    const top = generalTips(jax, "top");
    expect(top?.lane).toBe("top");
    expect(top?.tips.length).toBeGreaterThan(0);
    expect(top?.combos.length).toBeGreaterThan(0);
  });

  test("with no lane named is the champion's main lane", async () => {
    const ahri = await tipsFileFor("Ahri");
    expect(generalTips(ahri, undefined)?.lane).toBe("middle");
  });

  test("a lane the champion has no set for has none", async () => {
    expect(generalTips(await tipsFileFor("Ahri"), "support")).toBeUndefined();
  });

  test("a champion with no file shows no section", () => {
    expect(generalTips(undefined, "middle")).toBeUndefined();
    expect(generalTips(undefined, undefined)).toBeUndefined();
  });

  test("tips judged wrong and hidden stay out, and a set left empty shows nothing", async () => {
    const ahri = await tipsFileFor("Ahri");
    const set = ahri?.general[0];
    if (ahri === undefined || set === undefined) {
      throw new Error("Ahri has a general set");
    }
    const hiddenTips = set.tips.map((tip) => ({
      ...tip,
      hidden: true as const,
    }));
    const allHidden = {
      ...ahri,
      general: [{ ...set, tips: hiddenTips, combos: [] }],
    };
    expect(generalTips(allHidden, "middle")).toBeUndefined();
    const oneHidden = {
      ...ahri,
      general: [
        {
          ...set,
          tips: set.tips.map((tip, index) =>
            index === 0 ? { ...tip, hidden: true as const } : tip,
          ),
        },
      ],
    };
    expect(generalTips(oneHidden, "middle")?.tips).toHaveLength(
      set.tips.length - 1,
    );
  });
});
