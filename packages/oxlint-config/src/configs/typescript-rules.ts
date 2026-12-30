import type { DummyRuleMap } from "oxlint";

const rulesOf = (
  names: string,
  level: "error" | "off",
  prefix = "",
): DummyRuleMap =>
  Object.fromEntries(names.split(" ").map((n) => [`${prefix}${n}`, level]));

const TS_SIMPLE_ERROR_RULES =
  "no-array-delete no-base-to-string no-confusing-void-expression no-deprecated no-duplicate-enum-values no-duplicate-type-constituents no-dynamic-delete no-empty-object-type no-explicit-any no-extra-non-null-assertion no-extraneous-class no-floating-promises no-for-in-array no-generated-empty-object-type no-implied-eval no-invalid-void-type no-meaningless-void-operator no-misused-new no-misused-promises no-misused-spread no-mixed-enums no-namespace no-non-null-asserted-nullish-coalescing no-non-null-asserted-optional-chain no-non-null-assertion no-redundant-type-constituents no-require-imports no-this-alias no-unnecessary-boolean-literal-compare no-unnecessary-condition no-unnecessary-template-expression no-unnecessary-type-arguments no-unnecessary-type-assertion no-unnecessary-type-constraint no-unnecessary-type-conversion no-unnecessary-type-parameters no-unsafe-argument no-unsafe-assignment no-unsafe-call no-unsafe-class-instance-assignment no-unsafe-declaration-merging no-unsafe-enum-assignment no-unsafe-enum-comparison no-unsafe-function-type no-unsafe-member-access no-unsafe-return no-unsafe-unary-minus no-useless-default-assignment no-wrapper-object-types only-throw-error prefer-as-const prefer-literal-enum-member prefer-namespace-keyword prefer-promise-reject-errors prefer-reduce-type-parameter prefer-return-this-type";

/**
 * TypeScript strict + stylistic + type-aware rules (native Oxlint + tsgolint).
 */
export const typescriptRules: DummyRuleMap = {
  ...rulesOf(TS_SIMPLE_ERROR_RULES, "error", "typescript/"),
  "typescript/await-thenable": "error",
  "typescript/ban-ts-comment": [
    "error",
    {
      "ts-ignore": true,
      "ts-nocheck": true,
      "ts-expect-error": "allow-with-description",
      minimumDescriptionLength: 10,
    },
  ],
  "typescript/related-getter-setter-pairs": "error",
  "typescript/require-await": "error",
  "typescript/restrict-plus-operands": [
    "error",
    {
      allowAny: false,
      allowBoolean: false,
      allowNullish: false,
      allowNumberAndString: false,
      allowRegExp: false,
    },
  ],
  "typescript/restrict-template-expressions": [
    "error",
    {
      allowAny: false,
      allowBoolean: false,
      allowNever: false,
      allowNullish: false,
      allowNumber: false,
      allowRegExp: false,
    },
  ],
  "typescript/return-await": ["error", "error-handling-correctness-only"],
  "typescript/triple-slash-reference": "error",
  "typescript/unbound-method": "error",
  "typescript/unified-signatures": "error",
  "typescript/use-unknown-in-catch-callback-variable": "error",
  "typescript/adjacent-overload-signatures": "error",
  "typescript/array-type": "error",
  "typescript/ban-tslint-comment": "error",
  "typescript/class-literal-property-style": "error",
  "typescript/consistent-generic-constructors": "error",
  "typescript/consistent-indexed-object-style": "error",
  "typescript/consistent-type-assertions": "error",
  "typescript/consistent-type-definitions": ["error", "type"],
  "typescript/dot-notation": [
    "error",
    { allowIndexSignaturePropertyAccess: true },
  ],
  "typescript/no-confusing-non-null-assertion": "error",
  "typescript/no-inferrable-types": "error",
  "typescript/non-nullable-type-assertion-style": "error",
  "typescript/prefer-find": "error",
  "typescript/prefer-for-of": "error",
  "typescript/prefer-function-type": "error",
  "typescript/prefer-includes": "error",
  "typescript/prefer-nullish-coalescing": "error",
  "typescript/prefer-optional-chain": "error",
  "typescript/prefer-regexp-exec": "error",
  "typescript/prefer-string-starts-ends-with": "error",
  "typescript/consistent-type-imports": [
    "error",
    {
      prefer: "type-imports",
      disallowTypeAnnotations: true,
    },
  ],
  "typescript/consistent-type-exports": "error",
  "typescript/no-import-type-side-effects": "error",
  "typescript/no-unsafe-type-assertion": "error",
  "typescript/strict-void-return": "error",
  "typescript/switch-exhaustiveness-check": "error",
  "typescript/strict-boolean-expressions": "error",
  "typescript/prefer-readonly": "error",
  "typescript/require-array-sort-compare": "error",
  "typescript/method-signature-style": ["error", "property"],
};

const DISABLED_CORE_RULES =
  "constructor-super getter-return no-class-assign no-const-assign no-dupe-class-members no-dupe-keys no-func-assign no-import-assign no-new-native-nonconstructor no-obj-calls no-redeclare no-setter-return no-this-before-super no-undef no-unreachable no-unsafe-negation no-with";

/**
 * Core rules disabled on TypeScript files where TypeScript itself checks them.
 */
export const typescriptFileDisabledCoreRules: DummyRuleMap = {
  ...rulesOf(DISABLED_CORE_RULES, "off"),
  "no-var": "error",
  "prefer-const": "error",
  "prefer-rest-params": "error",
  "prefer-spread": "error",
};
