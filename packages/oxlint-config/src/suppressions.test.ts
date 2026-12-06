import { existsSync, mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  applySuppressions,
  buildSuppressionsFromDiagnostics,
  loadSuppressions,
  normalizeRuleCode,
  pruneSuppressions,
  writeSuppressions,
  type LintDiagnostic,
} from "./suppressions.js";

describe("normalizeRuleCode", () => {
  it("normalizes oxlint native and JS plugin codes", () => {
    expect(normalizeRuleCode("eslint(no-console)")).toBe("no-console");
    expect(normalizeRuleCode("typescript(no-explicit-any)")).toBe(
      "typescript/no-explicit-any",
    );
    expect(normalizeRuleCode("unicorn(filename-case)")).toBe(
      "unicorn/filename-case",
    );
    expect(normalizeRuleCode("sonarjs(cognitive-complexity)")).toBe(
      "sonarjs/cognitive-complexity",
    );
    expect(normalizeRuleCode("custom-rules/no-redundant-zod-parse")).toBe(
      "custom-rules/no-redundant-zod-parse",
    );
    expect(normalizeRuleCode(null)).toBeNull();
    expect(normalizeRuleCode("")).toBeNull();
  });
});

describe("applySuppressions & pruning", () => {
  const tmpDirs: string[] = [];

  afterEach(() => {
    for (const dir of tmpDirs) {
      rmSync(dir, { recursive: true, force: true });
    }
    tmpDirs.length = 0;
  });

  const sampleDiagnostics: LintDiagnostic[] = [
    {
      filename: "src/a.ts",
      line: 10,
      column: 1,
      severity: "error",
      code: "sonarjs/cognitive-complexity",
      message: "Too complex",
    },
    {
      filename: "src/a.ts",
      line: 20,
      column: 1,
      severity: "warning",
      code: "typescript/strict-boolean-expressions",
      message: "Warning should not be suppressed",
    },
  ];

  it("suppresses exact error counts while keeping warnings visible", () => {
    const result = applySuppressions(
      sampleDiagnostics,
      { "src/a.ts": { "sonarjs/cognitive-complexity": { count: 1 } } },
      "/repo",
      ["."],
    );
    expect(result.suppressedErrorCount).toBe(1);
    expect(result.staleSuppressions).toEqual([]);
    expect(result.activeDiagnostics).toHaveLength(1);
    expect(result.activeDiagnostics[0]?.severity).toBe("warning");
  });

  it("surfaces violations when actual count exceeds suppressed count", () => {
    const first = sampleDiagnostics[0];
    if (!first) {
      throw new Error("Expected sample diagnostic");
    }
    const twoErrors: LintDiagnostic[] = [first, { ...first, line: 30 }];
    const result = applySuppressions(
      twoErrors,
      { "src/a.ts": { "sonarjs/cognitive-complexity": { count: 1 } } },
      "/repo",
      ["."],
    );
    expect(result.activeDiagnostics).toHaveLength(2);
    expect(result.staleSuppressions).toEqual([]);
  });

  it("reports stale suppressions when errors are fixed", () => {
    const result = applySuppressions(
      [],
      { "src/a.ts": { "sonarjs/cognitive-complexity": { count: 1 } } },
      "/repo",
      ["."],
    );
    expect(result.staleSuppressions).toEqual([
      {
        filename: "src/a.ts",
        rule: "sonarjs/cognitive-complexity",
        expectedCount: 1,
        actualCount: 0,
      },
    ]);
  });

  it("does not flag unrelated files as stale during targeted file lint", () => {
    const result = applySuppressions(
      [],
      { "src/other.ts": { "sonarjs/cognitive-complexity": { count: 1 } } },
      "/repo",
      ["src/a.ts"],
    );
    expect(result.staleSuppressions).toEqual([]);
  });

  it("builds, persists, loads, and prunes suppressions cleanly", () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "oxlint-supp-"));
    tmpDirs.push(dir);
    const file = path.join(dir, "oxlint-suppressions.json");

    const built = buildSuppressionsFromDiagnostics(sampleDiagnostics, {}, dir, [
      ".",
    ]);
    writeSuppressions(file, built);
    expect(loadSuppressions(file)).toEqual({
      "src/a.ts": {
        "sonarjs/cognitive-complexity": { count: 1 },
      },
    });

    const pruned = pruneSuppressions([], built, dir, ["."]);
    writeSuppressions(file, pruned);
    expect(existsSync(file)).toBe(false);
  });
});
