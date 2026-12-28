#!/usr/bin/env bun

/**
 * Size and complexity ratchet for TypeScript, below the hard caps.
 *
 * The shared oxlint preset fails at the hard caps (complexity 20, nesting 4,
 * 500 counted lines per file, 400 per function). This check runs a second
 * oxlint pass at tighter targets and compares what it reports with the
 * committed `.cap-baseline.json`: new code must meet the targets, an existing
 * offender may not grow, and a fixed offender must be removed from the
 * baseline with `bun run cap-ratchet --update`. See `value-ratchet.ts` for the
 * comparison and update rules and `change-scope.ts` for how the change is
 * found.
 *
 * By default only files the change touches are judged: those that differ
 * between the working tree and its merge base with `CI_CHANGED_BASE` (set by
 * Woodpecker) or `origin/main`. `--all` judges the whole tree.
 *
 * Test files keep the preset's own test caps and are not measured here.
 */

import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { z } from "zod";
import { run } from "../lib/run.ts";
import { resolveChangeScope } from "./change-scope.ts";
import { runRatchet } from "./ratchet-run.ts";
import {
  compareKeys,
  type RatchetSpec,
  type RatchetValues,
} from "./value-ratchet.ts";

export const CAP_BASELINE_FILE = ".cap-baseline.json";

const CAP_TARGETS: ReadonlyMap<string, number> = new Map([
  ["complexity", 15],
  ["max-depth", 3],
  ["max-lines", 400],
  ["max-lines-per-function", 200],
]);

/** Name a function without one in oxlint's message is recorded under. */
export const ANONYMOUS = "<anonymous>";

const NAMED_RULES = new Set(["complexity", "max-lines-per-function"]);

export const CAP_SPEC: RatchetSpec = {
  name: "cap-ratchet",
  rules: [...CAP_TARGETS.keys()],
  targets: CAP_TARGETS,
  groupOf: capKeyGroup,
};

/**
 * Paths the probe does not measure. Generated code is both not hand-written
 * and the probe's whole runtime (about 63 s with it, a quarter second
 * without). `build/` and `dist/` are deliberately absent: oxlint already skips
 * gitignored output, and tracked `src/build/` directories are real source.
 * The test globs are the preset's test-file definition.
 */
export const CAP_IGNORE_PATTERNS: readonly string[] = [
  "**/generated/**",
  "**/*.generated.ts",
  "**/architecture-fixtures/**",
  "packages/discord-video-stream/**",
  "packages/glitter-context/src/generated-data.ts",
  "packages/tasknotes-server/src/protocol/generated.ts",
  "**/*.test.ts",
  "**/*.test.tsx",
  "**/*.js",
  "**/*.mjs",
  "**/*.cjs",
  "**/*.jsx",
  "**/*.astro",
  "**/*.vue",
  "**/*.svelte",
];

/** Every tracked TypeScript root outside `sandbox/`. */
export const CAP_LINT_TARGETS: readonly string[] = [
  "packages",
  "scripts",
  "ci",
  "vitest.config.ts",
];

type OxlintRuleEntry =
  | ["error" | "off"]
  | ["error" | "off", Record<string, unknown>];

export type ProbeOverride = {
  files: string[];
  plugins?: string[];
  rules: Record<string, OxlintRuleEntry>;
};

export type ProbeConfig = {
  plugins: string[];
  /** JavaScript plugins, by absolute specifier. */
  jsPlugins?: { name: string; specifier: string }[];
  categories: Record<string, "off">;
  rules: Record<string, OxlintRuleEntry>;
  overrides?: ProbeOverride[];
};

function countExpectedRules(config: ProbeConfig): number {
  const enabled = new Set<string>();
  for (const [rule, [severity]] of Object.entries(config.rules)) {
    if (severity !== "off") {
      enabled.add(rule);
    }
  }
  for (const override of config.overrides ?? []) {
    for (const [rule, [severity]] of Object.entries(override.rules)) {
      if (severity !== "off") {
        enabled.add(rule);
      }
    }
  }
  return enabled.size;
}

/** Every oxlint category, all switched off: a probe enables rules by name. */
export function categoriesOff(): Record<string, "off"> {
  return Object.fromEntries(
    [
      "correctness",
      "suspicious",
      "pedantic",
      "perf",
      "style",
      "restriction",
      "nursery",
    ].map((category) => [category, "off" as const]),
  );
}

function target(rule: string): number {
  const value = CAP_TARGETS.get(rule);
  if (value === undefined) {
    throw new Error(`cap-ratchet: no target for ${rule}`);
  }
  return value;
}

/** A standalone oxlint config with only the four size rules enabled. */
export function capProbeConfig(): ProbeConfig {
  return {
    plugins: [],
    categories: categoriesOff(),
    rules: {
      complexity: ["error", { max: target("complexity") }],
      "max-depth": ["error", { max: target("max-depth") }],
      "max-lines": [
        "error",
        { max: target("max-lines"), skipBlankLines: false, skipComments: true },
      ],
      "max-lines-per-function": [
        "error",
        {
          max: target("max-lines-per-function"),
          skipBlankLines: true,
          skipComments: true,
        },
      ],
    },
  };
}

const DiagnosticSchema = z.object({
  code: z.string(),
  filename: z.string(),
  message: z.string(),
  help: z.string().optional(),
});
export type Diagnostic = z.infer<typeof DiagnosticSchema>;

const ReportSchema = z.object({
  diagnostics: z.array(DiagnosticSchema),
  number_of_files: z.number().int().nonnegative(),
  number_of_rules: z.number().int().nonnegative(),
});
type ProbeReport = z.infer<typeof ReportSchema>;

/**
 * Message formats by diagnostic code. `max-lines` carries its maximum in
 * `help`, so its pattern matches `message` and `help` joined by a space.
 */
const MESSAGE_PATTERNS = new Map<string, { rule: string; pattern: RegExp }>([
  [
    "eslint(complexity)",
    {
      rule: "complexity",
      pattern:
        /^(?<kind>.+?)(?: `(?<name>[^`]+)`)? has a complexity of (?<value>\d+)\. Maximum allowed is (?<max>\d+)\.$/u,
    },
  ],
  [
    "eslint(max-lines-per-function)",
    {
      rule: "max-lines-per-function",
      pattern:
        /^The (?<kind>.+?)(?: `(?<name>[^`]+)`)? has too many lines \((?<value>\d+)\)\. Maximum allowed is (?<max>\d+)\.$/u,
    },
  ],
  [
    "eslint(max-depth)",
    {
      rule: "max-depth",
      pattern:
        /^Blocks are nested too deeply \((?<value>\d+)\)\. Maximum allowed is (?<max>\d+)\.$/u,
    },
  ],
  [
    "eslint(max-lines)",
    {
      rule: "max-lines",
      pattern:
        /^File has too many lines \((?<value>\d+)\)\. Maximum allowed is (?<max>\d+)\.$/u,
    },
  ],
]);

type Offender = {
  rule: string;
  file: string;
  name: string | undefined;
  value: number;
};

/**
 * Turn one diagnostic into an offender. Anything unexpected throws: message
 * drift on an oxlint upgrade must fail loudly, never shrink the baseline.
 */
export function parseDiagnostic(diagnostic: Diagnostic): Offender {
  const format = MESSAGE_PATTERNS.get(diagnostic.code);
  if (format === undefined) {
    throw new Error(`cap-ratchet: unexpected rule ${diagnostic.code}`);
  }
  const text =
    format.rule === "max-lines"
      ? `${diagnostic.message} ${diagnostic.help ?? ""}`
      : diagnostic.message;
  const groups = format.pattern.exec(text)?.groups;
  const value = Number(groups?.["value"]);
  const max = Number(groups?.["max"]);
  if (!Number.isInteger(value) || max !== target(format.rule)) {
    throw new Error(
      `cap-ratchet: unrecognised ${diagnostic.code} message (target ${String(target(format.rule))}): ${text}`,
    );
  }
  const file = diagnostic.filename.replaceAll("\\", "/");
  if (/[#~]/u.test(file)) {
    throw new Error(`cap-ratchet: path ${file} contains a key separator`);
  }
  return { rule: format.rule, file, name: groups?.["name"], value };
}

function baseKey(offender: Offender): string {
  return NAMED_RULES.has(offender.rule)
    ? `${offender.file}#${offender.name ?? ANONYMOUS}`
    : offender.file;
}

/**
 * Baseline values. When several offenders share a key (same-named or
 * anonymous functions, several deep blocks in one file), the largest keeps
 * the bare key and the rest get `~2`, `~3`, ... in descending order.
 */
export function buildCapValues(offenders: readonly Offender[]): RatchetValues {
  const grouped = new Map<string, Map<string, number[]>>();
  for (const offender of offenders) {
    const byKey = grouped.get(offender.rule) ?? new Map<string, number[]>();
    const key = baseKey(offender);
    byKey.set(key, [...(byKey.get(key) ?? []), offender.value]);
    grouped.set(offender.rule, byKey);
  }
  const values: RatchetValues = new Map();
  for (const rule of CAP_SPEC.rules) {
    const ruleValues = new Map<string, number>();
    const byKey = grouped.get(rule) ?? new Map<string, number[]>();
    for (const key of [...byKey.keys()].sort(compareKeys)) {
      const sorted = (byKey.get(key) ?? []).sort((a, b) => b - a);
      for (const [index, value] of sorted.entries()) {
        ruleValues.set(
          index === 0 ? key : `${key}~${String(index + 1)}`,
          value,
        );
      }
    }
    values.set(rule, ruleValues);
  }
  return values;
}

/** The file a baseline key belongs to; "worse" is judged per file. */
export function capKeyGroup(key: string): string {
  const withoutSuffix = key.replace(/~\d+$/u, "");
  const separator = withoutSuffix.indexOf("#");
  return separator === -1 ? withoutSuffix : withoutSuffix.slice(0, separator);
}

export type ProbeOptions = {
  /** The ratchet's name, for error messages (default `cap-ratchet`). */
  name?: string;
  oxlint: string;
  cwd: string;
  config?: ProbeConfig;
  ignorePatterns?: readonly string[];
  lintTargets?: readonly string[];
};

/**
 * Run oxlint once with the config on stdin. The process runs from `cwd`
 * (the repository root): `--ignore-pattern` resolves against it, whereas
 * `ignorePatterns` inside a config file would resolve against the config's
 * own location. The loaded rule count is asserted so a config that fails to
 * load cannot pass as "no findings".
 */
export async function runProbe(options: ProbeOptions): Promise<ProbeReport> {
  const config = options.config ?? capProbeConfig();
  const ignores = options.ignorePatterns ?? CAP_IGNORE_PATTERNS;
  const useTempConfig = process.platform === "win32";
  const tempDir = useTempConfig
    ? await mkdtemp(path.join(os.tmpdir(), "cap-ratchet-"))
    : undefined;
  const configArg =
    tempDir === undefined ? "/dev/stdin" : path.join(tempDir, "oxlint.json");
  try {
    if (tempDir !== undefined) {
      await Bun.write(configArg, JSON.stringify(config));
    }
    const subprocess = Bun.spawn(
      [
        options.oxlint,
        "-c",
        configArg,
        "-f",
        "json",
        ...ignores.map((pattern) => `--ignore-pattern=${pattern}`),
        ...(options.lintTargets ?? CAP_LINT_TARGETS),
      ],
      {
        cwd: options.cwd,
        stdin: useTempConfig ? "ignore" : new Blob([JSON.stringify(config)]),
        stdout: "pipe",
        stderr: "pipe",
        windowsHide: true,
      },
    );
    const [stdout, stderr, exitCode] = await Promise.all([
      new Response(subprocess.stdout).text(),
      new Response(subprocess.stderr).text(),
      subprocess.exited,
    ]);
    const name = options.name ?? CAP_SPEC.name;
    const report = parseProbeOutput(name, stdout, stderr, exitCode);
    const expectedRules = countExpectedRules(config);
    if (report.number_of_rules !== expectedRules) {
      throw new Error(
        `${name}: oxlint loaded ${String(report.number_of_rules)} rules, expected ${String(expectedRules)}`,
      );
    }
    return report;
  } finally {
    if (tempDir !== undefined) {
      await rm(tempDir, { recursive: true, force: true });
    }
  }
}

function parseProbeOutput(
  name: string,
  stdout: string,
  stderr: string,
  exitCode: number,
): ProbeReport {
  const failure = `${name}: oxlint probe failed (exit ${String(exitCode)}):\n${stdout}${stderr}`;
  // oxlint exits 1 when it reports errors, which is the normal case here.
  if ((exitCode !== 0 && exitCode !== 1) || stderr.trim() !== "") {
    throw new Error(failure);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(stdout);
  } catch (error) {
    throw new Error(failure, { cause: error });
  }
  return ReportSchema.parse(parsed);
}

/** Measure every tracked offender. */
export async function measureCaps(
  options: ProbeOptions & { tracked: ReadonlySet<string> },
): Promise<RatchetValues> {
  const report = await runProbe(options);
  const offenders = report.diagnostics
    .map((diagnostic) => parseDiagnostic(diagnostic))
    .filter((offender) => options.tracked.has(offender.file));
  return buildCapValues(offenders);
}

/** The file universe: every tracked path, and every new one git would add. */
export async function trackedFiles(repoRoot: string): Promise<Set<string>> {
  const result = await run(
    ["git", "ls-files", "-z", "--cached", "--others", "--exclude-standard"],
    { cwd: repoRoot, capture: true, echoCapturedStdout: false },
  );
  return new Set(result.stdout.split("\0").filter((file) => file !== ""));
}

/** The pinned oxlint binary, from the lint preset's install. */
export function oxlintBinary(repoRoot: string): string {
  return path.join(repoRoot, "packages/oxlint-config/node_modules/.bin/oxlint");
}

async function main(): Promise<void> {
  const repoRoot = path.join(import.meta.dirname, "..", "..");
  const oxlint = oxlintBinary(repoRoot);
  process.exitCode = await runRatchet({
    spec: CAP_SPEC,
    baselinePath: path.join(repoRoot, CAP_BASELINE_FILE),
    argv: process.argv.slice(2),
    measure: async () =>
      measureCaps({
        oxlint,
        cwd: repoRoot,
        tracked: await trackedFiles(repoRoot),
      }),
    changeScope: async () =>
      resolveChangeScope({
        name: CAP_SPEC.name,
        repoRoot,
        env: Bun.env,
        baselineFile: CAP_BASELINE_FILE,
      }),
    log: (line) => {
      console.log(line);
    },
  });
}

if (import.meta.main) {
  await main();
}
