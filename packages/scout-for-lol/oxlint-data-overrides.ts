// A2-5a (AI-1834) shrink-only per-file overrides for newly linted Scout data
// scripts (burn-down in A2-5b/A2-5c, AI-1712).
// Generated from oxlint JSON output: each file disables only the exact rules
// it violated at intake so every other rule is enforced immediately.

const scoutDataOverridesByFile: Record<string, readonly string[]> = {
  // 8 diagnostics at intake: unicorn/consistent-function-scoping (2), unicorn/import-style (1), unicorn/no-useless-undefined (1), unicorn/numeric-separators-style (4)
  "packages/data/scripts/ability-facts.test.ts": [
    "unicorn/consistent-function-scoping",
    "unicorn/import-style",
    "unicorn/no-useless-undefined",
    "unicorn/numeric-separators-style",
  ],
  // 20 diagnostics at intake: array-callback-return (1), complexity (2), max-lines (1), regexp/no-super-linear-backtracking (3), regexp/prefer-w (3), sonarjs/cognitive-complexity (5), typescript/prefer-optional-chain (1), unicorn-extra/prefer-simple-condition-first (1), unicorn/no-array-callback-reference (3)
  "packages/data/scripts/ability-facts.ts": [
    "array-callback-return",
    "complexity",
    "max-lines",
    "regexp/no-super-linear-backtracking",
    "regexp/prefer-w",
    "sonarjs/cognitive-complexity",
    "typescript/prefer-optional-chain",
    "unicorn-extra/prefer-simple-condition-first",
    "unicorn/no-array-callback-reference",
  ],
  // 1 diagnostic at intake: sonarjs/cognitive-complexity (1)
  "packages/data/scripts/augment-names.ts": ["sonarjs/cognitive-complexity"],
  // 1 diagnostic at intake: typescript/strict-void-return (1)
  "packages/data/scripts/backfill-patch-notes.ts": [
    "typescript/strict-void-return",
  ],
  // 1 diagnostic remaining: unicorn/no-await-expression-member (1)
  "packages/data/scripts/decisions/rejudge.ts": [
    "unicorn/no-await-expression-member",
  ],
  // 3 diagnostics at intake: typescript/restrict-template-expressions (2), unicorn/import-style (1)
  "packages/data/scripts/generate-asset-manifest.ts": [
    "typescript/restrict-template-expressions",
    "unicorn/import-style",
  ],
  // 1 diagnostic at intake: unicorn/import-style (1)
  "packages/data/scripts/generate-game-facts.ts": ["unicorn/import-style"],
  // 1 diagnostic at intake: unicorn/import-style (1)
  "packages/data/scripts/generate-patch-changes.ts": ["unicorn/import-style"],
  // 2 diagnostics at intake: typescript/no-misused-spread (1), unicorn/prefer-string-replace-all (1)
  "packages/data/scripts/generate-scout-client-protocol.ts": [
    "typescript/no-misused-spread",
    "unicorn/prefer-string-replace-all",
  ],
  // 3 diagnostics at intake: max-depth (1), sonarjs/cognitive-complexity (1), typescript/restrict-template-expressions (1)
  "packages/data/scripts/pipeline/calibrate.ts": [
    "max-depth",
    "sonarjs/cognitive-complexity",
    "typescript/restrict-template-expressions",
  ],
  // 10 diagnostics remaining: custom-rules/no-type-guards (2), typescript/no-deprecated (3), typescript/no-import-type-side-effects (1), typescript/no-redundant-type-constituents (1), unicorn-extra/prefer-simple-condition-first (2), unicorn/consistent-function-scoping (1)
  "packages/data/scripts/pipeline/combos.ts": [
    "custom-rules/no-type-guards",
    "typescript/no-deprecated",
    "typescript/no-import-type-side-effects",
    "typescript/no-redundant-type-constituents",
    "unicorn-extra/prefer-simple-condition-first",
    "unicorn/consistent-function-scoping",
  ],
  // 2 diagnostics remaining: custom-rules/no-re-exports (1), unicorn/prefer-export-from (1)
  "packages/data/scripts/pipeline/context.ts": [
    "custom-rules/no-re-exports",
    "unicorn/prefer-export-from",
  ],
  // 3 diagnostics remaining: complexity (1), sonarjs/cognitive-complexity (1), typescript/no-deprecated (1)
  "packages/data/scripts/pipeline/escalate.ts": [
    "complexity",
    "sonarjs/cognitive-complexity",
    "typescript/no-deprecated",
  ],
  // 5 diagnostics remaining: max-depth (1), max-params (1), sonarjs/cognitive-complexity (2), typescript/no-meaningless-void-operator (1)
  "packages/data/scripts/pipeline/fill.ts": [
    "max-depth",
    "max-params",
    "sonarjs/cognitive-complexity",
    "typescript/no-meaningless-void-operator",
  ],
  // 10 diagnostics remaining: complexity (1), custom-rules/naming-convention (3), max-depth (1), max-lines (1), sonarjs/cognitive-complexity (1), typescript/require-array-sort-compare (1), unicorn-extra/prefer-simple-condition-first (1), unicorn/no-await-expression-member (1)
  "packages/data/scripts/pipeline/full-run.ts": [
    "complexity",
    "custom-rules/naming-convention",
    "max-depth",
    "max-lines",
    "sonarjs/cognitive-complexity",
    "typescript/require-array-sort-compare",
    "unicorn-extra/prefer-simple-condition-first",
    "unicorn/no-await-expression-member",
  ],
  // 1 diagnostic remaining: max-params (1)
  "packages/data/scripts/pipeline/generate.ts": ["max-params"],
  // 3 diagnostics at intake: max-depth (1), sonarjs/cognitive-complexity (1), typescript/no-unnecessary-type-conversion (1)
  "packages/data/scripts/pipeline/marks.ts": [
    "max-depth",
    "sonarjs/cognitive-complexity",
    "typescript/no-unnecessary-type-conversion",
  ],
  // 1 diagnostic at intake: sonarjs/cognitive-complexity (1)
  "packages/data/scripts/pipeline/passes.ts": ["sonarjs/cognitive-complexity"],
  // 1 diagnostic at intake: sonarjs/cognitive-complexity (1)
  "packages/data/scripts/pipeline/patch-refresh-plan.ts": [
    "sonarjs/cognitive-complexity",
  ],
  // 12 diagnostics remaining: complexity (1), max-depth (1), sonarjs/cognitive-complexity (1), typescript/no-unsafe-assignment (4), typescript/no-unsafe-call (2), typescript/no-unsafe-member-access (1), typescript/no-unsafe-return (1), typescript/require-array-sort-compare (1)
  "packages/data/scripts/pipeline/patch-refresh.ts": [
    "complexity",
    "max-depth",
    "sonarjs/cognitive-complexity",
    "typescript/no-unsafe-assignment",
    "typescript/no-unsafe-call",
    "typescript/no-unsafe-member-access",
    "typescript/no-unsafe-return",
    "typescript/require-array-sort-compare",
  ],
  // 6 diagnostics remaining: complexity (1), sonarjs/cognitive-complexity (1), typescript/require-array-sort-compare (1), unicorn-extra/prefer-simple-condition-first (1), unicorn/no-await-expression-member (2)
  "packages/data/scripts/pipeline/refs-only.ts": [
    "complexity",
    "sonarjs/cognitive-complexity",
    "typescript/require-array-sort-compare",
    "unicorn-extra/prefer-simple-condition-first",
    "unicorn/no-await-expression-member",
  ],
  // 2 diagnostics remaining: sonarjs/cognitive-complexity (1), typescript/no-deprecated (1)
  "packages/data/scripts/pipeline/repair.ts": [
    "sonarjs/cognitive-complexity",
    "typescript/no-deprecated",
  ],
  // 1 diagnostic remaining: unicorn/consistent-function-scoping (1)
  "packages/data/scripts/pipeline/run.ts": [
    "unicorn/consistent-function-scoping",
  ],
  // 1 diagnostic remaining: unicorn/prefer-array-find (1)
  "packages/data/scripts/pipeline/search-experiment.ts": [
    "unicorn/prefer-array-find",
  ],
  // 1 diagnostic at intake: preserve-caught-error (1)
  "packages/data/scripts/riot-patch.ts": ["preserve-caught-error"],
  // 6 diagnostics remaining: typescript/no-deprecated (1), unicorn/consistent-existence-index-check (3), unicorn/consistent-function-scoping (1), unicorn/no-useless-undefined (1)
  "packages/data/scripts/sample/pipeline.ts": [
    "typescript/no-deprecated",
    "unicorn/consistent-existence-index-check",
    "unicorn/consistent-function-scoping",
    "unicorn/no-useless-undefined",
  ],
  // 2 diagnostics at intake: sonarjs/cognitive-complexity (1), unicorn/prefer-spread (1)
  "packages/data/scripts/sample/review-set.ts": [
    "sonarjs/cognitive-complexity",
    "unicorn/prefer-spread",
  ],
  // 1 diagnostic at intake: unicorn/consistent-function-scoping (1)
  "packages/data/scripts/tips-batch.test.ts": [
    "unicorn/consistent-function-scoping",
  ],
  // 12 diagnostics at intake: complexity (1), max-depth (4), max-lines (1), sonarjs/cognitive-complexity (2), typescript/prefer-optional-chain (1), unicorn-extra/prefer-simple-condition-first (2), unicorn/no-useless-undefined (1)
  "packages/data/scripts/tips-batch.ts": [
    "complexity",
    "max-depth",
    "max-lines",
    "sonarjs/cognitive-complexity",
    "typescript/prefer-optional-chain",
    "unicorn-extra/prefer-simple-condition-first",
    "unicorn/no-useless-undefined",
  ],
  // 2 diagnostics remaining: typescript/no-deprecated (2)
  "packages/data/scripts/tips-eval/batch-sample.ts": [
    "typescript/no-deprecated",
  ],
  // 13 diagnostics at intake: typescript/no-unsafe-assignment (5), typescript/no-unsafe-call (1), typescript/no-unsafe-member-access (7)
  "packages/data/scripts/tips-eval/projection-inputs.ts": [
    "typescript/no-unsafe-assignment",
    "typescript/no-unsafe-call",
    "typescript/no-unsafe-member-access",
  ],
  // 5 diagnostics remaining: sonarjs/cognitive-complexity (1), typescript/prefer-optional-chain (1), unicorn/no-await-expression-member (2), unicorn/prefer-native-coercion-functions (1)
  "packages/data/scripts/tips-eval/rejudge-tips.ts": [
    "sonarjs/cognitive-complexity",
    "typescript/prefer-optional-chain",
    "unicorn/no-await-expression-member",
    "unicorn/prefer-native-coercion-functions",
  ],
  // 6 diagnostics remaining: no-shadow (1), unicorn/consistent-function-scoping (3), unicorn/no-array-callback-reference (2)
  "packages/data/scripts/tips-eval/thick-report.ts": [
    "no-shadow",
    "unicorn/consistent-function-scoping",
    "unicorn/no-array-callback-reference",
  ],
  // 4 diagnostics remaining: unicorn/no-array-callback-reference (2), unicorn/require-array-join-separator (2)
  "packages/data/scripts/tips-eval/thick-sample.ts": [
    "unicorn/no-array-callback-reference",
    "unicorn/require-array-join-separator",
  ],
  // 11 diagnostics at intake: typescript/no-unsafe-assignment (6), typescript/no-unsafe-call (2), typescript/no-unsafe-member-access (3)
  "packages/data/scripts/tips-model.ts": [
    "typescript/no-unsafe-assignment",
    "typescript/no-unsafe-call",
    "typescript/no-unsafe-member-access",
  ],
  // 3 diagnostics at intake: unicorn/consistent-function-scoping (1), unicorn/prefer-string-raw (2)
  "packages/data/scripts/update-changelog.test.ts": [
    "unicorn/consistent-function-scoping",
    "unicorn/prefer-string-raw",
  ],
  // 2 diagnostics at intake: typescript/restrict-template-expressions (2)
  "packages/data/scripts/update-changelog.ts": [
    "typescript/restrict-template-expressions",
  ],
  // 2 diagnostics at intake: typescript/restrict-template-expressions (2)
  "packages/data/scripts/update-data-dragon-paths.ts": [
    "typescript/restrict-template-expressions",
  ],
  // 1 diagnostic at intake: custom-rules/no-re-exports (1)
  "packages/data/scripts/update-data-dragon-schemas.ts": [
    "custom-rules/no-re-exports",
  ],
  // 3 diagnostics at intake: unicorn/numeric-separators-style (3)
  "packages/data/scripts/update-data-dragon.test.ts": [
    "unicorn/numeric-separators-style",
  ],
  // 5 diagnostics at intake: max-lines (1), unicorn-extra/prefer-simple-condition-first (1), unicorn/no-useless-undefined (1), unicorn/numeric-separators-style (2)
  "packages/data/scripts/update-data-dragon.ts": [
    "max-lines",
    "unicorn-extra/prefer-simple-condition-first",
    "unicorn/no-useless-undefined",
    "unicorn/numeric-separators-style",
  ],
};

export const scoutDataLintOverrides = Object.entries(
  scoutDataOverridesByFile,
).map(([file, rules]) => ({
  files: [file],
  rules: Object.fromEntries(
    rules.map((rule): [string, "off"] => [rule, "off"]),
  ),
}));
