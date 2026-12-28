import { describe, expect, test } from "vitest";
import { isValidPlanCoverage } from "./coverage.ts";

describe("isValidPlanCoverage", () => {
  test("requires exact 1-to-1 coverage for single-item movie or episode attempts", () => {
    expect(isValidPlanCoverage(["m1"], ["m1"])).toBe(true);
    expect(isValidPlanCoverage(["m1"], [])).toBe(false);
    expect(isValidPlanCoverage(["m1"], ["m2"])).toBe(false);
    expect(isValidPlanCoverage(["m1"], ["m1", "m1"])).toBe(false);
  });

  test("allows non-empty duplicate-free subsets for multi-episode season packs", () => {
    const season = Array.from({ length: 60 }, (_, i) => `ep-${String(i + 1)}`);
    const cour1 = season.slice(0, 24);
    expect(isValidPlanCoverage(season, season)).toBe(true);
    expect(isValidPlanCoverage(season, cour1)).toBe(true);
    expect(isValidPlanCoverage(season, [])).toBe(false);
    expect(isValidPlanCoverage(season, [...cour1, "ep-1"])).toBe(false);
    expect(isValidPlanCoverage(season, [...cour1, "unknown"])).toBe(false);
  });
});
