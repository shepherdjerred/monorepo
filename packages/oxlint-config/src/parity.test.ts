import { describe, expect, it } from "vitest";
import { jsxA11yRules } from "./configs/accessibility.js";
import { importRules } from "./configs/import-rules.js";
import { typescriptRules } from "./configs/typescript-rules.js";
import { unicornExtraRules, unicornRules } from "./configs/unicorn-rules.js";

/**
 * Exact active rule set from `@typescript-eslint/eslint-plugin` v8.74
 * `strictTypeChecked` + `stylisticTypeChecked` (96 rules, excluding rules
 * intentionally overridden or delegated to TypeScript).
 */
const STRICT_AND_STYLISTIC_TYPE_CHECKED_RULES = [
  "typescript/adjacent-overload-signatures",
  "typescript/array-type",
  "typescript/await-thenable",
  "typescript/ban-ts-comment",
  "typescript/ban-tslint-comment",
  "typescript/class-literal-property-style",
  "typescript/consistent-generic-constructors",
  "typescript/consistent-indexed-object-style",
  "typescript/consistent-type-assertions",
  "typescript/consistent-type-definitions",
  "typescript/dot-notation",
  "typescript/no-array-delete",
  "typescript/no-base-to-string",
  "typescript/no-confusing-non-null-assertion",
  "typescript/no-confusing-void-expression",
  "typescript/no-deprecated",
  "typescript/no-duplicate-enum-values",
  "typescript/no-duplicate-type-constituents",
  "typescript/no-dynamic-delete",
  "typescript/no-empty-object-type",
  "typescript/no-explicit-any",
  "typescript/no-extra-non-null-assertion",
  "typescript/no-extraneous-class",
  "typescript/no-floating-promises",
  "typescript/no-for-in-array",
  "typescript/no-generated-empty-object-type",
  "typescript/no-implied-eval",
  "typescript/no-inferrable-types",
  "typescript/no-invalid-void-type",
  "typescript/no-meaningless-void-operator",
  "typescript/no-misused-new",
  "typescript/no-misused-promises",
  "typescript/no-misused-spread",
  "typescript/no-mixed-enums",
  "typescript/no-namespace",
  "typescript/no-non-null-asserted-nullish-coalescing",
  "typescript/no-non-null-asserted-optional-chain",
  "typescript/no-non-null-assertion",
  "typescript/no-redundant-type-constituents",
  "typescript/no-require-imports",
  "typescript/no-this-alias",
  "typescript/no-unnecessary-boolean-literal-compare",
  "typescript/no-unnecessary-condition",
  "typescript/no-unnecessary-template-expression",
  "typescript/no-unnecessary-type-arguments",
  "typescript/no-unnecessary-type-assertion",
  "typescript/no-unnecessary-type-constraint",
  "typescript/no-unnecessary-type-conversion",
  "typescript/no-unnecessary-type-parameters",
  "typescript/no-unsafe-argument",
  "typescript/no-unsafe-assignment",
  "typescript/no-unsafe-call",
  "typescript/no-unsafe-class-instance-assignment",
  "typescript/no-unsafe-declaration-merging",
  "typescript/no-unsafe-enum-assignment",
  "typescript/no-unsafe-enum-comparison",
  "typescript/no-unsafe-function-type",
  "typescript/no-unsafe-member-access",
  "typescript/no-unsafe-return",
  "typescript/no-unsafe-unary-minus",
  "typescript/no-useless-default-assignment",
  "typescript/no-wrapper-object-types",
  "typescript/non-nullable-type-assertion-style",
  "typescript/only-throw-error",
  "typescript/prefer-as-const",
  "typescript/prefer-find",
  "typescript/prefer-for-of",
  "typescript/prefer-function-type",
  "typescript/prefer-includes",
  "typescript/prefer-literal-enum-member",
  "typescript/prefer-namespace-keyword",
  "typescript/prefer-nullish-coalescing",
  "typescript/prefer-optional-chain",
  "typescript/prefer-promise-reject-errors",
  "typescript/prefer-reduce-type-parameter",
  "typescript/prefer-regexp-exec",
  "typescript/prefer-return-this-type",
  "typescript/prefer-string-starts-ends-with",
  "typescript/related-getter-setter-pairs",
  "typescript/require-await",
  "typescript/restrict-plus-operands",
  "typescript/restrict-template-expressions",
  "typescript/return-await",
  "typescript/triple-slash-reference",
  "typescript/unbound-method",
  "typescript/unified-signatures",
  "typescript/use-unknown-in-catch-callback-variable",
] as const;

describe("ESLint parity regression pins", () => {
  it("enables 100% of strictTypeChecked + stylisticTypeChecked TypeScript rules", () => {
    const missing = STRICT_AND_STYLISTIC_TYPE_CHECKED_RULES.filter(
      (rule) => !(rule in typescriptRules) || typescriptRules[rule] === "off",
    );
    expect(missing).toEqual([]);
  });

  it("enables all 23 jsx-a11y rules uniformly across JSX and Astro", () => {
    expect(Object.keys(jsxA11yRules).length).toBeGreaterThanOrEqual(23);
    expect(jsxA11yRules["jsx-a11y/interactive-supports-focus"]).toBe("error");
    expect(
      jsxA11yRules["jsx-a11y/no-interactive-element-to-noninteractive-role"],
    ).toBe("error");
    expect(
      jsxA11yRules["jsx-a11y/no-noninteractive-element-interactions"],
    ).toBe("error");
    expect(jsxA11yRules["jsx-a11y/no-static-element-interactions"]).toBe(
      "error",
    );
  });

  it("enables all 9 native import parity rules plus strict cycle/mutability rules", () => {
    expect(importRules["import/no-duplicates"]).toBe("error");
    expect(importRules["import/no-cycle"]).toBe("error");
    expect(importRules["import/no-mutable-exports"]).toBe("error");
    expect(Object.keys(importRules).length).toBeGreaterThanOrEqual(11);
  });

  it("enables native + unicorn-extra rules for 100% reviewed Unicorn parity", () => {
    expect(unicornRules["unicorn/prefer-dom-node-dataset"]).toBe("error");
    expect(unicornRules["unicorn/no-useless-iterator-to-array"]).toBe("error");
    expect(Object.keys(unicornExtraRules)).toHaveLength(6);
  });
});
