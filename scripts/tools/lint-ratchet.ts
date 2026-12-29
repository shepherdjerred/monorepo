#!/usr/bin/env bun

/**
 * Lint ratchet: per-file counts of the lint rules on probation.
 *
 * A rule on probation is never in the shared oxlint preset. Its findings are
 * allowed but never silent: this check runs one oxlint pass from the
 * repository root with a generated config that enables only those rules, and
 * compares the number of findings per rule and file with the committed
 * `.lint-ratchet-baseline.json` (`rule -> file -> count`). A new file or a
 * higher count fails; a lower count fails until `bun run lint-ratchet
 * --update` records it; `--update` refuses an increase unless
 * `--allow-increase=<rule>` is given, so a deliberate increase is one
 * reviewable line in the baseline diff. When a rule's map is empty, one change
 * moves it into the preset as an error and off this list.
 *
 * The comparison and update rules are the cap ratchet's (`value-ratchet.ts`),
 * and the probe, ignore list and file universe are `cap-ratchet.ts`'s. A change
 * to the rules themselves (the custom-rules plugin, oxlint or this file) is judged
 * against the whole tree, because it can move counts in files it does not
 * touch.
 */

import path from "node:path";
import {
  CAP_IGNORE_PATTERNS,
  CAP_LINT_TARGETS,
  oxlintBinary,
  runProbe,
  trackedFiles,
  categoriesOff,
  type Diagnostic,
  type ProbeConfig,
  type ProbeOptions,
} from "./cap-ratchet.ts";
import type { Environment } from "./change-scope.ts";
import { resolveChangeScope, runRatchet } from "./ratchet-run.ts";
import type { RatchetSpec, RatchetValues } from "./value-ratchet.ts";

export const LINT_RATCHET_BASELINE_FILE = ".lint-ratchet-baseline.json";

/**
 * Rules on probation, as oxlint config keys.
 *
 * The preset enables `react/immutability`, `react/purity` and
 * `react/set-state-in-effect` for `.tsx` files of workspaces with `react:
 * true`. They are counted here on every TypeScript file, so hooks in `.ts`
 * files and workspaces without the React rules are covered too.
 *
 * The two `jsx-a11y/*` rules flag legitimate UX (focus moved into an opened
 * dialog or search box) and media with no caption source, so existing uses are
 * counted rather than removed. The preset still errors on both in `.astro`.
 */
const NON_TEST_PROBATION_RULES: readonly string[] = [
  "custom-rules/no-re-exports",
  "custom-rules/no-render-phase-updates",
  "custom-rules/no-use-effect",
  "jsx-a11y/media-has-caption",
  "jsx-a11y/no-autofocus",
  "react/immutability",
  "react/purity",
  "react/refs",
  "react/set-state-in-effect",
];

const TEST_PROBATION_RULES: readonly string[] = ["vitest/expect-expect"];

const TEST_RULE_SET = new Set<string>(TEST_PROBATION_RULES);

const TEST_FILE_PATTERNS: readonly string[] = ["**/*.test.ts", "**/*.test.tsx"];

const TEST_IGNORE_PATTERNS: readonly string[] = CAP_IGNORE_PATTERNS.filter(
  (pattern) => !TEST_FILE_PATTERNS.includes(pattern),
);

const VITEST_ASSERT_FUNCTION_NAMES: readonly string[] = [
  "expect",
  "expect*",
  "expect.*",
  "assert",
  "assert*",
  "assert.*",
  "verify*",
  "check*",
];

export const PROBATION_RULES: readonly string[] = [
  ...NON_TEST_PROBATION_RULES,
  ...TEST_PROBATION_RULES,
];

export const LINT_RATCHET_SPEC: RatchetSpec = {
  name: "lint-ratchet",
  rules: PROBATION_RULES,
  // A key is a file, and a file is the unit "worse" is judged on.
  groupOf: (key) => key,
};

/** The built custom-rules plugin, relative to the repository root. */
export const CUSTOM_RULES_PLUGIN =
  "packages/oxlint-config/dist/rules/plugin.js";

/**
 * Changed paths that can move counts anywhere in the tree: the rules' source,
 * the oxlint version that ships the native rules, and this check's own config.
 */
const RULE_SOURCES = [
  "packages/oxlint-config/src/rules/",
  "packages/oxlint-config/package.json",
  "scripts/tools/lint-ratchet.ts",
];

/** A standalone oxlint config with only the non-test probation rules enabled. */
export function lintProbeConfig(
  pluginPath: string,
  rules: readonly string[] = NON_TEST_PROBATION_RULES,
): ProbeConfig {
  return {
    // The native `react/*` and `jsx-a11y/*` rules load only with their plugin
    // enabled.
    plugins: ["react", "jsx-a11y"],
    jsPlugins: [{ name: "custom-rules", specifier: pluginPath }],
    categories: categoriesOff(),
    rules: Object.fromEntries(rules.map((rule) => [rule, ["error"]])),
  };
}

/** A standalone oxlint config for test-file probation rules (`vitest/*`). */
export function testLintProbeConfig(
  rules: readonly string[] = TEST_PROBATION_RULES,
): ProbeConfig {
  return {
    plugins: [],
    categories: categoriesOff(),
    rules: {},
    overrides: [
      {
        files: [...TEST_FILE_PATTERNS],
        plugins: ["vitest"],
        rules: Object.fromEntries(
          rules.map((rule) => [
            rule,
            [
              "error",
              { assertFunctionNames: [...VITEST_ASSERT_FUNCTION_NAMES] },
            ],
          ]),
        ),
      },
    ],
  };
}

/** `custom-rules/no-use-effect` is reported as `custom-rules(no-use-effect)`. */
function diagnosticCode(rule: string): string {
  const separator = rule.indexOf("/");
  if (separator === -1) {
    return `eslint(${rule})`;
  }
  return `${rule.slice(0, separator)}(${rule.slice(separator + 1)})`;
}

/**
 * Count findings per rule and tracked file. A diagnostic for no configured
 * rule throws: it means the config and the output disagree.
 */
export function buildCountValues(
  diagnostics: readonly Diagnostic[],
  tracked: ReadonlySet<string>,
  rules: readonly string[] = PROBATION_RULES,
): RatchetValues {
  const ruleOfCode = new Map(rules.map((rule) => [diagnosticCode(rule), rule]));
  const counts = new Map<string, Map<string, number>>(
    rules.map((rule) => [rule, new Map<string, number>()]),
  );
  for (const diagnostic of diagnostics) {
    const rule = ruleOfCode.get(diagnostic.code);
    if (rule === undefined) {
      throw new Error(
        `lint-ratchet: unexpected diagnostic ${diagnostic.code} in ${diagnostic.filename}`,
      );
    }
    const file = diagnostic.filename.replaceAll("\\", "/");
    if (tracked.has(file)) {
      const byFile = counts.get(rule) ?? new Map<string, number>();
      byFile.set(file, (byFile.get(file) ?? 0) + 1);
      counts.set(rule, byFile);
    }
  }
  return counts;
}

/** Measure every tracked file's count of each probation rule. */
export async function measureCounts(
  options: Omit<ProbeOptions, "name" | "config"> & {
    pluginPath: string;
    tracked: ReadonlySet<string>;
    rules?: readonly string[];
  },
): Promise<RatchetValues> {
  const rules = options.rules ?? PROBATION_RULES;
  const nonTestRules = rules.filter((rule) => !TEST_RULE_SET.has(rule));
  const testRules = rules.filter((rule) => TEST_RULE_SET.has(rule));
  const probes: Promise<{ diagnostics: readonly Diagnostic[] }>[] = [];
  if (nonTestRules.length > 0) {
    probes.push(
      runProbe({
        ...options,
        name: LINT_RATCHET_SPEC.name,
        config: lintProbeConfig(options.pluginPath, nonTestRules),
      }),
    );
  }
  if (testRules.length > 0) {
    probes.push(
      runProbe({
        ...options,
        name: LINT_RATCHET_SPEC.name,
        config: testLintProbeConfig(testRules),
        ignorePatterns: options.ignorePatterns ?? TEST_IGNORE_PATTERNS,
      }),
    );
  }
  const reports = await Promise.all(probes);
  const diagnostics = reports.flatMap((report) => report.diagnostics);
  return buildCountValues(diagnostics, options.tracked, rules);
}

/** Whether a change touches what the rules report, not just where. */
export function touchesRuleSources(changed: ReadonlySet<string>): boolean {
  return [...changed].some((file) =>
    RULE_SOURCES.some((source) => file.startsWith(source)),
  );
}

/** Per-rule totals for the log: findings and files. */
export function describeCounts(current: RatchetValues): string[] {
  return [...current].map(([rule, byFile]) => {
    const total = [...byFile.values()].reduce((sum, count) => sum + count, 0);
    return `${LINT_RATCHET_SPEC.name}: ${rule} ${String(total)} finding(s) in ${String(byFile.size)} file(s)`;
  });
}

export type LintRatchetOptions = {
  repoRoot: string;
  argv: readonly string[];
  env: Environment;
  log: (line: string) => void;
  /** Defaults to the pinned oxlint from the lint preset's install. */
  oxlint?: string;
  /** Defaults to the built plugin under `repoRoot`. */
  pluginPath?: string;
  lintTargets?: readonly string[];
};

async function validateManifestSourceEntryPoints(
  file: string,
  pkgDir: string,
  text: string,
): Promise<string[]> {
  const parsed: unknown = JSON.parse(text);
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return [];
  }
  const entries = new Map<string, unknown>(Object.entries(parsed)).get(
    "sourceEntryPoints",
  );
  if (entries === undefined) return [];
  if (!Array.isArray(entries)) {
    return [`${file}: sourceEntryPoints must be an array of paths`];
  }
  const errors: string[] = [];
  for (const entry of entries) {
    if (typeof entry !== "string" || entry.length === 0) {
      errors.push(`${file}: sourceEntryPoints contains a non-string entry`);
    } else if (entry.includes("*")) {
      errors.push(
        `${file}: sourceEntryPoints entry "${entry}" must not contain globs`,
      );
    } else if (!(await Bun.file(path.resolve(pkgDir, entry)).exists())) {
      errors.push(`${file}: sourceEntryPoints entry "${entry}" does not exist`);
    }
  }
  return errors;
}

/**
 * Validate every tracked `package.json`'s `sourceEntryPoints` entries exist and
 * contain no globs. Throws on any invalid or missing entry.
 */
export async function validateSourceEntryPoints(
  repoRoot: string,
  tracked: ReadonlySet<string>,
): Promise<void> {
  const errors: string[] = [];
  for (const file of tracked) {
    if (file !== "package.json" && !file.endsWith("/package.json")) continue;
    const absManifest = path.join(repoRoot, file);
    const text = await Bun.file(absManifest).text();
    if (!text.includes("sourceEntryPoints")) continue;
    errors.push(
      ...(await validateManifestSourceEntryPoints(
        file,
        path.dirname(absManifest),
        text,
      )),
    );
  }
  if (errors.length > 0) {
    throw new Error(
      `lint-ratchet: invalid sourceEntryPoints:\n${errors.join("\n")}`,
    );
  }
}

/** Check or update the lint ratchet; returns the process exit code. */
export async function runLintRatchet(
  options: LintRatchetOptions,
): Promise<number> {
  const { repoRoot, argv, log } = options;
  const pluginPath =
    options.pluginPath ?? path.join(repoRoot, CUSTOM_RULES_PLUGIN);
  if (!(await Bun.file(pluginPath).exists())) {
    throw new Error(
      `lint-ratchet: ${pluginPath} is missing; run \`bunx turbo run build --filter=@shepherdjerred/oxlint-config\``,
    );
  }
  const tracked = await trackedFiles(repoRoot);
  await validateSourceEntryPoints(repoRoot, tracked);
  const scope = argv.includes("--all")
    ? undefined
    : await resolveChangeScope({
        name: LINT_RATCHET_SPEC.name,
        repoRoot,
        env: options.env,
        baselineFile: LINT_RATCHET_BASELINE_FILE,
      });
  const wholeTree = scope !== undefined && touchesRuleSources(scope.groups);
  if (wholeTree) {
    log(
      `${LINT_RATCHET_SPEC.name}: the change touches the rules; judging every file`,
    );
  }
  return runRatchet({
    spec: LINT_RATCHET_SPEC,
    baselinePath: path.join(repoRoot, LINT_RATCHET_BASELINE_FILE),
    argv: wholeTree ? [...argv, "--all"] : argv,
    measure: async () => {
      const current = await measureCounts({
        oxlint: options.oxlint ?? oxlintBinary(repoRoot),
        cwd: repoRoot,
        pluginPath,
        lintTargets: options.lintTargets ?? CAP_LINT_TARGETS,
        tracked,
      });
      for (const line of describeCounts(current)) {
        log(line);
      }
      return current;
    },
    // Without `--all`, the scope was resolved above.
    changeScope: () => Promise.resolve(scope ?? unresolvedScope()),
    log,
  });
}

function unresolvedScope(): never {
  throw new Error("lint-ratchet: the change scope is unresolved");
}

if (import.meta.main) {
  process.exitCode = await runLintRatchet({
    repoRoot: path.join(import.meta.dirname, "..", ".."),
    argv: process.argv.slice(2),
    env: Bun.env,
    log: (line) => {
      console.log(line);
    },
  });
}
