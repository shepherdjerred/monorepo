import type { DummyRuleMap, OxlintOverride } from "oxlint";

/** Native Oxlint `oxc` correctness & bug-catcher rules. */
export const oxcRules: DummyRuleMap = {
  "oxc/approx-constant": "error",
  "oxc/bad-bitwise-operator": "error",
  "oxc/branches-sharing-code": "error",
  "oxc/misrefactored-assign-op": "error",
  "oxc/no-const-enum": "error",
};

/** Native Oxlint `promise` correctness rules. */
export const promiseRules: DummyRuleMap = {
  "promise/no-callback-in-promise": "error",
  "promise/no-multiple-resolved": "error",
  "promise/no-nesting": "error",
  "promise/no-new-statics": "error",
  "promise/no-return-in-finally": "error",
  "promise/no-return-wrap": "error",
  "promise/valid-params": "error",
};

const ASSERT_FNS =
  "expect,expect*,expect.*,assert,assert*,assert.*,verify*,check*".split(",");

/** Native Oxlint `vitest` test hygiene rules for test files. */
export function vitestOverride(): OxlintOverride {
  return {
    files: [
      "**/*.test.ts",
      "**/*.test.tsx",
      "**/*.integration.test.ts",
      "**/*.dom.test.ts",
      "**/*.dom.test.tsx",
    ],
    plugins: ["vitest"],
    rules: {
      "vitest/expect-expect": ["error", { assertFunctionNames: ASSERT_FNS }],
      "vitest/hoisted-apis-on-top": "error",
      "vitest/no-disabled-tests": "error",
      "vitest/no-duplicate-hooks": "error",
      "vitest/no-focused-tests": "error",
      "vitest/no-identical-title": "error",
      "vitest/no-import-node-test": "error",
      "vitest/no-test-return-statement": "error",
      "vitest/require-awaited-expect-poll": "error",
      "vitest/valid-describe-callback": "error",
      "vitest/valid-expect-in-promise": "error",
      "vitest/valid-title": "error",
    },
  };
}
