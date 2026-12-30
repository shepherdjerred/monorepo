import type { DummyRuleMap } from "oxlint";

const errorRules = (list: string, prefix = ""): DummyRuleMap =>
  Object.fromEntries(
    list
      .trim()
      .split(/\s+/u)
      .map((name) => [`${prefix}${name}`, "error"]),
  );

const RESTRICTED_NODE_IMPORTS: readonly (readonly [string, string])[] = [
  ["fs", "Use Bun.file() / Bun.write() instead of Node fs."],
  ["node:fs", "Use Bun.file() / Bun.write() instead of Node fs."],
  ["fs/promises", "Use Bun.file() / Bun.write() instead of Node fs/promises."],
  [
    "child_process",
    "Use Bun.spawn() / Bun.spawnSync() (with windowsHide: true) instead of Node child_process.",
  ],
  [
    "node:child_process",
    "Use Bun.spawn() / Bun.spawnSync() (with windowsHide: true) instead of Node child_process.",
  ],
  ["crypto", "Use Bun.CryptoHasher or Web Crypto API instead of Node crypto."],
  ["path", "Use Bun.pathToFileURL or import from 'node:path' if needed."],
];

/**
 * The preset's `no-restricted-imports` paths. oxlint replaces a rule's options
 * wholesale, so a config that bans more imports spreads this list into its own.
 */
export const restrictedNodeImportPaths: readonly {
  readonly name: string;
  readonly message: string;
}[] = RESTRICTED_NODE_IMPORTS.map(([name, message]) => ({ name, message }));

const QUALITY_LIMIT_RULES: DummyRuleMap = {
  complexity: ["error", { max: 20 }],
  "max-depth": ["error", { max: 4 }],
  "max-params": ["error", { max: 4 }],
  "max-lines": [
    "error",
    { max: 500, skipBlankLines: false, skipComments: true },
  ],
  "max-lines-per-function": [
    "error",
    { max: 400, skipBlankLines: true, skipComments: true },
  ],
  "no-console": ["error", { allow: ["warn", "error"] }],
  "no-shadow": "error",
  "no-restricted-imports": ["error", { paths: [...restrictedNodeImportPaths] }],
};

const CORE_ERROR_RULES = errorRules(`
  constructor-super for-direction getter-return no-async-promise-executor
  no-case-declarations no-class-assign no-compare-neg-zero no-cond-assign
  no-const-assign no-constant-binary-expression no-constant-condition
  no-control-regex no-debugger no-delete-var no-dupe-class-members
  no-dupe-else-if no-dupe-keys no-duplicate-case no-empty no-empty-pattern
  no-empty-static-block no-ex-assign no-extra-boolean-cast no-fallthrough
  no-func-assign no-global-assign no-import-assign no-irregular-whitespace
  no-loss-of-precision no-misleading-character-class
  no-new-native-nonconstructor no-nonoctal-decimal-escape no-obj-calls
  no-prototype-builtins no-redeclare no-regex-spaces no-self-assign
  no-setter-return no-shadow-restricted-names no-sparse-arrays
  no-this-before-super no-unassigned-vars no-unreachable no-unsafe-finally
  no-unsafe-negation no-unsafe-optional-chaining no-unused-labels
  no-unused-private-class-members no-useless-catch no-useless-escape no-with
  preserve-caught-error array-callback-return default-case-last
  grouped-accessor-pairs guard-for-in no-constructor-return no-new-func
  no-script-url no-self-compare no-unmodified-loop-condition
  no-unreachable-loop no-useless-assignment radix require-yield use-isnan
  valid-typeof no-array-constructor no-unused-expressions no-useless-constructor
  no-empty-function prefer-regex-literals
`);

const REGEXP_ERROR_RULES = errorRules(
  `
  confusing-quantifier control-character-escape match-any negation
  no-contradiction-with-assertion no-dupe-characters-character-class
  no-dupe-disjunctions no-empty-alternative no-empty-capturing-group
  no-empty-character-class no-empty-group no-empty-lookarounds-assertion
  no-empty-string-literal no-escape-backspace no-extra-lookaround-assertions
  no-invalid-regexp no-invisible-character no-lazy-ends no-legacy-features
  no-misleading-capturing-group no-misleading-unicode-character
  no-missing-g-flag no-non-standard-flag no-obscure-range no-optional-assertion
  no-potentially-useless-backreference no-super-linear-backtracking
  no-trivially-nested-assertion no-trivially-nested-quantifier
  no-unused-capturing-group no-useless-assertions no-useless-backreference
  no-useless-character-class no-useless-dollar-replacements no-useless-escape
  no-useless-flag no-useless-lazy no-useless-non-capturing-group
  no-useless-quantifier no-useless-range no-useless-set-operand
  no-useless-string-literal no-useless-two-nums-quantifier no-zero-quantifier
  optimal-lookaround-quantifier optimal-quantifier-concatenation
  prefer-character-class prefer-d prefer-plus-quantifier
  prefer-predefined-assertion prefer-question-quantifier prefer-range
  prefer-set-operation prefer-star-quantifier prefer-unicode-codepoint-escapes
  prefer-w simplify-set-operations sort-flags strict use-ignore-case
`,
  "regexp/",
);

/**
 * Core ESLint, Regexp, ESLint-comments, No-secrets, and SonarJS rules.
 */
export const coreRules: DummyRuleMap = {
  ...CORE_ERROR_RULES,
  "no-unused-vars": [
    "error",
    {
      argsIgnorePattern: "^_",
      varsIgnorePattern: "^_",
      caughtErrorsIgnorePattern: "^_",
    },
  ],
  eqeqeq: ["error", "always", { null: "ignore" }],
  ...QUALITY_LIMIT_RULES,
};

export const jsPluginBaseRules: DummyRuleMap = {
  ...REGEXP_ERROR_RULES,
  "eslint-comments/no-unlimited-disable": "error",
  "eslint-comments/require-description": "error",
  "eslint-comments/no-duplicate-disable": "error",
  "eslint-comments/no-unused-enable": "error",
  "eslint-comments/no-restricted-disable": [
    "error",
    "@typescript-eslint/no-explicit-any",
    "@typescript-eslint/no-unsafe-assignment",
    "typescript/no-explicit-any",
    "typescript/no-unsafe-assignment",
  ],
  "eslint-comments/no-use": ["error", { allow: ["eslint-disable-next-line"] }],
  "no-secrets/no-secrets": [
    "error",
    {
      tolerance: 4.5,
      ignoreContent: [
        "vaults/[a-z0-9]+/items/[a-z0-9-]+",
        "^op://[a-z0-9]+/[a-z0-9]+/",
        "^age1(?:pq1)?[a-z0-9]+$",
      ],
    },
  ],
  "sonarjs/cognitive-complexity": ["error", 15],
};
