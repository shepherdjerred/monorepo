import { describe, expect, test } from "vitest";
import { checkPlatformConventions, formatConventionsReport } from "./index.ts";
import { repoPath } from "./helpers.ts";
import { ALL_GATES, evaluateAllowlist, type AllowlistEntry } from "./rules.ts";
import { CAPABILITY_MATRIX } from "./matrix.ts";

describe("evaluateAllowlist (bidirectional shrinking allowlist)", () => {
  const sampleAllowlist: readonly AllowlistEntry[] = [
    {
      id: "existing-item",
      reason: "Documented temporary migration debt",
      owner: "ws3",
      removalCondition: "Remove after migration PR lands",
    },
  ];

  test("passes when observed matches allowlist exactly", () => {
    const result = evaluateAllowlist(["existing-item"], sampleAllowlist);
    expect(result.unexpected).toEqual([]);
    expect(result.stale).toEqual([]);
    expect(result.invalidEntries).toEqual([]);
    expect(result.allowlisted).toHaveLength(1);
  });

  test("fails on unexpected new violations", () => {
    const result = evaluateAllowlist(
      ["existing-item", "new-violation"],
      sampleAllowlist,
    );
    expect(result.unexpected).toEqual(["new-violation"]);
    expect(result.stale).toEqual([]);
  });

  test("fails on stale allowlist entries once fixed", () => {
    const result = evaluateAllowlist([], sampleAllowlist);
    expect(result.unexpected).toEqual([]);
    expect(result.stale.map((entry) => entry.id)).toEqual(["existing-item"]);
  });

  test("rejects entries missing reason, owner, or removalCondition", () => {
    const result = evaluateAllowlist(
      ["bad"],
      [{ id: "bad", reason: "", owner: "ws3", removalCondition: "soon" }],
    );
    expect(result.invalidEntries).toHaveLength(1);
  });
});

test("repoPath turns a Windows path into the allowlist's form", () => {
  expect(repoPath(String.raw`packages\hub\src\index.ts`)).toBe(
    "packages/hub/src/index.ts",
  );
});

describe("checkPlatformConventions", () => {
  test("every CAPABILITY_MATRIX entry has a unique workspace", () => {
    const names = CAPABILITY_MATRIX.map((entry) => entry.workspace);
    expect(new Set(names).size).toBe(names.length);
    expect(names.length).toBeGreaterThan(0);
  });

  test("passes all 8 gates on the live repository", async () => {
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
  }, 30_000);
});
