import { describe, expect, test } from "vitest";
import { checkPlatformConventions, formatConventionsReport } from "./index.ts";
import { ALL_GATES } from "./rules.ts";
import { CAPABILITY_MATRIX } from "./matrix.ts";

describe("checkPlatformConventions", () => {
  test("every CAPABILITY_MATRIX entry has a unique workspace", () => {
    const names = CAPABILITY_MATRIX.map((entry) => entry.workspace);
    expect(new Set(names).size).toBe(names.length);
    expect(names.length).toBeGreaterThan(0);
  });

  test("passes all 9 gates on the live repository", async () => {
    const report = await checkPlatformConventions();
    expect(report.matrixErrors).toEqual([]);
    expect(report.gates.map((gate) => gate.id)).toEqual([...ALL_GATES]);
    for (const gate of report.gates) {
      expect(
        {
          id: gate.id,
          violations: gate.violations,
          stale: gate.staleAllowlist,
        },
        `Gate ${gate.id} failed`,
      ).toEqual({ id: gate.id, violations: [], stale: [] });
    }
    expect(report.ok).toBe(true);
    const formatted = formatConventionsReport(report);
    expect(formatted).toContain("Platform Conventions Gate");
    expect(formatted).toContain("| onepassword | PASS");
    expect(formatted).toContain("| baselines   | PASS");
  }, 60_000);
});
