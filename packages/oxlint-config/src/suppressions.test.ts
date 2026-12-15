import path from "node:path";
import { describe, expect, it } from "vitest";
import { normalizeRelativePath, normalizeRuleCode } from "./suppressions.js";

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

describe("normalizeRelativePath", () => {
  it("produces forward-slash relative paths from absolute or relative inputs", () => {
    const cwd = path.resolve("/repo/packages/demo");
    expect(normalizeRelativePath(cwd, path.join(cwd, "src", "index.ts"))).toBe(
      "src/index.ts",
    );
    expect(normalizeRelativePath(cwd, "src/index.ts")).toBe("src/index.ts");
  });
});
