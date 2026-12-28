// A2-5a (AI-1834) shrink-only per-file overrides for newly linted Scout data
// scripts (228 diagnostics across 49 files at intake; burn-down in A2-5b/A2-5c, AI-1712).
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
  // 1 diagnostic at intake: custom-rules/no-parent-imports (1)
  "packages/data/scripts/decisions/judge-report.ts": [
    "custom-rules/no-parent-imports",
  ],
  // 3 diagnostics at intake: custom-rules/no-parent-imports (2), unicorn/no-await-expression-member (1)
  "packages/data/scripts/decisions/rejudge.ts": [
    "custom-rules/no-parent-imports",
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
  // 1 diagnostic at intake: custom-rules/no-parent-imports (1)
  "packages/data/scripts/pipeline/combos-only.ts": [
    "custom-rules/no-parent-imports",
  ],
  // 13 diagnostics at intake: custom-rules/no-parent-imports (1), custom-rules/no-type-assertions (1), custom-rules/no-type-guards (2), typescript/no-deprecated (3), typescript/no-import-type-side-effects (1), typescript/no-redundant-type-constituents (1), typescript/no-unsafe-type-assertion (1), unicorn-extra/prefer-simple-condition-first (2), unicorn/consistent-function-scoping (1)
  "packages/data/scripts/pipeline/combos.ts": [
    "custom-rules/no-parent-imports",
    "custom-rules/no-type-assertions",
    "custom-rules/no-type-guards",
    "typescript/no-deprecated",
    "typescript/no-import-type-side-effects",
    "typescript/no-redundant-type-constituents",
    "typescript/no-unsafe-type-assertion",
    "unicorn-extra/prefer-simple-condition-first",
    "unicorn/consistent-function-scoping",
  ],
  // 4 diagnostics at intake: custom-rules/no-parent-imports (2), custom-rules/no-re-exports (1), unicorn/prefer-export-from (1)
  "packages/data/scripts/pipeline/context.ts": [
    "custom-rules/no-parent-imports",
    "custom-rules/no-re-exports",
    "unicorn/prefer-export-from",
  ],
  // 3 diagnostics at intake: custom-rules/no-parent-imports (1), custom-rules/no-type-assertions (1), typescript/no-unsafe-type-assertion (1)
  "packages/data/scripts/pipeline/draft.ts": [
    "custom-rules/no-parent-imports",
    "custom-rules/no-type-assertions",
    "typescript/no-unsafe-type-assertion",
  ],
  // 4 diagnostics at intake: complexity (1), custom-rules/no-parent-imports (1), sonarjs/cognitive-complexity (1), typescript/no-deprecated (1)
  "packages/data/scripts/pipeline/escalate.ts": [
    "complexity",
    "custom-rules/no-parent-imports",
    "sonarjs/cognitive-complexity",
    "typescript/no-deprecated",
  ],
  // 9 diagnostics at intake: custom-rules/no-type-assertions (2), max-depth (1), max-params (1), sonarjs/cognitive-complexity (2), typescript/no-meaningless-void-operator (1), typescript/no-unsafe-type-assertion (2)
  "packages/data/scripts/pipeline/fill.ts": [
    "custom-rules/no-type-assertions",
    "max-depth",
    "max-params",
    "sonarjs/cognitive-complexity",
    "typescript/no-meaningless-void-operator",
    "typescript/no-unsafe-type-assertion",
  ],
  // 12 diagnostics at intake: complexity (1), custom-rules/naming-convention (3), custom-rules/no-type-assertions (2), max-depth (1), max-lines (1), sonarjs/cognitive-complexity (1), typescript/require-array-sort-compare (1), unicorn-extra/prefer-simple-condition-first (1), unicorn/no-await-expression-member (1)
  "packages/data/scripts/pipeline/full-run.ts": [
    "complexity",
    "custom-rules/naming-convention",
    "custom-rules/no-type-assertions",
    "max-depth",
    "max-lines",
    "sonarjs/cognitive-complexity",
    "typescript/require-array-sort-compare",
    "unicorn-extra/prefer-simple-condition-first",
    "unicorn/no-await-expression-member",
  ],
  // 8 diagnostics at intake: custom-rules/no-parent-imports (1), custom-rules/no-type-assertions (3), max-params (1), typescript/no-unsafe-type-assertion (3)
  "packages/data/scripts/pipeline/generate.ts": [
    "custom-rules/no-parent-imports",
    "custom-rules/no-type-assertions",
    "max-params",
    "typescript/no-unsafe-type-assertion",
  ],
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
  // 13 diagnostics at intake: complexity (1), custom-rules/no-parent-imports (1), max-depth (1), sonarjs/cognitive-complexity (1), typescript/no-unsafe-assignment (4), typescript/no-unsafe-call (2), typescript/no-unsafe-member-access (1), typescript/no-unsafe-return (1), typescript/require-array-sort-compare (1)
  "packages/data/scripts/pipeline/patch-refresh.ts": [
    "complexity",
    "custom-rules/no-parent-imports",
    "max-depth",
    "sonarjs/cognitive-complexity",
    "typescript/no-unsafe-assignment",
    "typescript/no-unsafe-call",
    "typescript/no-unsafe-member-access",
    "typescript/no-unsafe-return",
    "typescript/require-array-sort-compare",
  ],
  // 7 diagnostics at intake: complexity (1), custom-rules/no-parent-imports (1), sonarjs/cognitive-complexity (1), typescript/require-array-sort-compare (1), unicorn-extra/prefer-simple-condition-first (1), unicorn/no-await-expression-member (2)
  "packages/data/scripts/pipeline/refs-only.ts": [
    "complexity",
    "custom-rules/no-parent-imports",
    "sonarjs/cognitive-complexity",
    "typescript/require-array-sort-compare",
    "unicorn-extra/prefer-simple-condition-first",
    "unicorn/no-await-expression-member",
  ],
  // 5 diagnostics at intake: custom-rules/no-parent-imports (1), custom-rules/no-type-assertions (1), sonarjs/cognitive-complexity (1), typescript/no-deprecated (1), typescript/no-unsafe-type-assertion (1)
  "packages/data/scripts/pipeline/repair.ts": [
    "custom-rules/no-parent-imports",
    "custom-rules/no-type-assertions",
    "sonarjs/cognitive-complexity",
    "typescript/no-deprecated",
    "typescript/no-unsafe-type-assertion",
  ],
  // 4 diagnostics at intake: custom-rules/no-parent-imports (3), unicorn/consistent-function-scoping (1)
  "packages/data/scripts/pipeline/run.ts": [
    "custom-rules/no-parent-imports",
    "unicorn/consistent-function-scoping",
  ],
  // 4 diagnostics at intake: custom-rules/no-parent-imports (3), unicorn/prefer-array-find (1)
  "packages/data/scripts/pipeline/search-experiment.ts": [
    "custom-rules/no-parent-imports",
    "unicorn/prefer-array-find",
  ],
  // 2 diagnostics at intake: custom-rules/no-parent-imports (2)
  "packages/data/scripts/pipeline/state.ts": ["custom-rules/no-parent-imports"],
  // 1 diagnostic at intake: custom-rules/no-parent-imports (1)
  "packages/data/scripts/pipeline/triage.ts": [
    "custom-rules/no-parent-imports",
  ],
  // 2 diagnostics at intake: custom-rules/no-type-assertions (1), typescript/no-unsafe-type-assertion (1)
  "packages/data/scripts/pipeline/units.ts": [
    "custom-rules/no-type-assertions",
    "typescript/no-unsafe-type-assertion",
  ],
  // 1 diagnostic at intake: preserve-caught-error (1)
  "packages/data/scripts/riot-patch.ts": ["preserve-caught-error"],
  // 8 diagnostics at intake: custom-rules/no-parent-imports (2), typescript/no-deprecated (1), unicorn/consistent-existence-index-check (3), unicorn/consistent-function-scoping (1), unicorn/no-useless-undefined (1)
  "packages/data/scripts/sample/pipeline.ts": [
    "custom-rules/no-parent-imports",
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
  // 3 diagnostics at intake: custom-rules/no-parent-imports (1), typescript/no-deprecated (2)
  "packages/data/scripts/tips-eval/batch-sample.ts": [
    "custom-rules/no-parent-imports",
    "typescript/no-deprecated",
  ],
  // 1 diagnostic at intake: custom-rules/no-parent-imports (1)
  "packages/data/scripts/tips-eval/eval-filter.ts": [
    "custom-rules/no-parent-imports",
  ],
  // 1 diagnostic at intake: custom-rules/no-parent-imports (1)
  "packages/data/scripts/tips-eval/eval-tips.ts": [
    "custom-rules/no-parent-imports",
  ],
  // 13 diagnostics at intake: typescript/no-unsafe-assignment (5), typescript/no-unsafe-call (1), typescript/no-unsafe-member-access (7)
  "packages/data/scripts/tips-eval/projection-inputs.ts": [
    "typescript/no-unsafe-assignment",
    "typescript/no-unsafe-call",
    "typescript/no-unsafe-member-access",
  ],
  // 6 diagnostics at intake: custom-rules/no-parent-imports (1), sonarjs/cognitive-complexity (1), typescript/prefer-optional-chain (1), unicorn/no-await-expression-member (2), unicorn/prefer-native-coercion-functions (1)
  "packages/data/scripts/tips-eval/rejudge-tips.ts": [
    "custom-rules/no-parent-imports",
    "sonarjs/cognitive-complexity",
    "typescript/prefer-optional-chain",
    "unicorn/no-await-expression-member",
    "unicorn/prefer-native-coercion-functions",
  ],
  // 7 diagnostics at intake: custom-rules/no-parent-imports (1), no-shadow (1), unicorn/consistent-function-scoping (3), unicorn/no-array-callback-reference (2)
  "packages/data/scripts/tips-eval/thick-report.ts": [
    "custom-rules/no-parent-imports",
    "no-shadow",
    "unicorn/consistent-function-scoping",
    "unicorn/no-array-callback-reference",
  ],
  // 5 diagnostics at intake: custom-rules/no-parent-imports (1), unicorn/no-array-callback-reference (2), unicorn/require-array-join-separator (2)
  "packages/data/scripts/tips-eval/thick-sample.ts": [
    "custom-rules/no-parent-imports",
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
