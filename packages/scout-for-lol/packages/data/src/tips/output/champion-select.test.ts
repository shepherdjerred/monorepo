import { describe, expect, test } from "vitest";
import {
  selectGeneralTips,
  selectMatchupTips,
  visibleTips,
} from "#src/tips/output/champion-select.ts";
import type {
  ChampionTipsFile,
  OutputTip,
} from "#src/tips/output/champion-tips.ts";

const hash = "a".repeat(64);

function tip(id: string, hidden = false): OutputTip {
  return {
    id,
    text: "Hold Charm until she steps up.",
    refs: [],
    pWrong: hidden ? 0.9 : 0.1,
    ...(hidden ? { hidden: true as const } : {}),
  };
}

const file: ChampionTipsFile = {
  schemaVersion: 1,
  champion: "Ahri",
  patch: "16.23.1",
  model: "m",
  promptVersion: "tips-4",
  general: [
    {
      lane: "middle",
      inputHash: hash,
      tips: [tip("a"), tip("b"), tip("c"), tip("d", true)],
      combos: [],
    },
    {
      lane: "support",
      inputHash: hash,
      tips: [tip("e"), tip("f"), tip("g", true)],
      combos: [],
    },
  ],
  matchups: [
    {
      lane: "middle",
      opponent: "Syndra",
      inputHash: hash,
      tips: [tip("h"), tip("i"), tip("j")],
      comboRefs: [],
    },
    {
      lane: "middle",
      opponent: "Zed",
      inputHash: hash,
      tips: [tip("k"), tip("l"), tip("m", true)],
      comboRefs: [],
    },
  ],
};

describe("selecting the tips a page shows", () => {
  test("a hidden tip is left out", () => {
    expect(visibleTips(file.general[0]?.tips ?? []).map((t) => t.id)).toEqual([
      "a",
      "b",
      "c",
    ]);
  });

  test("a champion's lane tips come with the patch they were written for", () => {
    const general = selectGeneralTips(file, "middle");
    expect(general?.patch).toBe("16.23.1");
    expect(general?.tips.map((t) => t.id)).toEqual(["a", "b", "c"]);
  });

  test("a lane the champion has no set for has no tips, and neither has a missing file", () => {
    expect(selectGeneralTips(file, "top")).toBeNull();
    expect(selectGeneralTips(null, "middle")).toBeNull();
    expect(selectMatchupTips(null, "middle", "Syndra")).toBeNull();
  });

  test("a set the hidden tips leave under the minimum is hidden whole", () => {
    expect(selectGeneralTips(file, "support")).toBeNull();
    expect(selectMatchupTips(file, "middle", "Zed")).toBeNull();
  });

  test("a matchup is found by lane and opponent key", () => {
    expect(
      selectMatchupTips(file, "middle", "Syndra")?.tips.map((t) => t.id),
    ).toEqual(["h", "i", "j"]);
    expect(selectMatchupTips(file, "top", "Syndra")).toBeNull();
    expect(selectMatchupTips(file, "middle", "Lux")).toBeNull();
  });
});
