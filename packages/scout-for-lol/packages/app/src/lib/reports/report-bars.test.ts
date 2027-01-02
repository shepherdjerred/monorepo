import { describe, expect, test } from "vitest";
import { reportBars } from "#src/lib/reports/report-bars.ts";
import { ranked } from "#src/lib/storybook/report-seeds.ts";

/** The words two rows get, the first of them at 66.8%. */
function said(second: number) {
  return reportBars(
    ranked([
      ["RiverQuartz", 0.668],
      ["TidalWren", second],
    ]),
  )?.bars.map((bar) => bar.value);
}

describe("reportBars", () => {
  test("draws a rate from 0 to 100", () => {
    const stored = ranked([
      ["RiverQuartz", 0.8],
      ["TidalWren", 0.4],
    ]);
    expect(reportBars(stored)).toEqual({
      measure: "Win rate",
      bars: [
        { name: "RiverQuartz", value: "80%", share: 0.8 },
        { name: "TidalWren", value: "40%", share: 0.4 },
      ],
    });
  });

  test("adds a decimal only to tell two rates apart", () => {
    expect(said(0.672)).toEqual(["66.8%", "67.2%"]);
    expect(said(0.668)).toEqual(["67%", "67%"]);
  });

  test("leaves a single figure and a time chart alone", () => {
    expect(reportBars(ranked([["RiverQuartz", 0.8]]))).toBeUndefined();
    expect(reportBars(null)).toBeUndefined();
  });
});
