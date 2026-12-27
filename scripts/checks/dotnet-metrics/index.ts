#!/usr/bin/env bun

/**
 * .NET SARIF metrics ratchet (CA1502, CA1505, CA1506) and suppression gate.
 */

import path from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";

const BASELINE_REL_PATH = "config/dotnet-metrics-baseline.json";
const TASKNOTES_PROJECTS_REL_PATH = "packages/tasknotes-windows/projects.json";
const ALLOWLISTED_RULE = "VSTHRD200";
const ALLOWLISTED_TOKEN = "DiagnosticSuppressor { Suppression Id: MSTEST0027,";

const METRIC_DIRECTIONS: ReadonlyMap<string, "max" | "min"> = new Map([
  ["CA1502", "max"],
  ["CA1505", "min"],
  ["CA1506", "max"],
]);

const METRIC_MESSAGE =
  /^'(?<symbol>[^']+)' (?:has a cyclomatic complexity of|has a maintainability index of|is coupled with) '(?<value>\d+)'/u;

const SuppressionSchema = z.object({
  kind: z.string().optional(),
  justification: z.string().optional(),
  properties: z.object({ suppressionType: z.string().optional() }).optional(),
});

const ResultSchema = z.object({
  ruleId: z.string(),
  level: z.string().optional(),
  message: z.object({ text: z.string() }),
  locations: z
    .array(
      z.object({
        physicalLocation: z
          .object({
            artifactLocation: z
              .object({ uri: z.string().optional() })
              .optional(),
          })
          .optional(),
      }),
    )
    .optional(),
  suppressions: z.array(SuppressionSchema).optional(),
});

const SarifSchema = z.object({
  version: z.string(),
  runs: z.array(z.object({ results: z.array(ResultSchema).optional() })),
});

const BaselineSchema = z.object({
  schemaVersion: z.literal(1),
  metrics: z.record(z.string(), z.number().int().nonnegative()),
});

const ProjectsSchema = z.object({
  schemaVersion: z.literal(1),
  projects: z.array(
    z.object({
      path: z.string().endsWith(".csproj"),
      classification: z.string(),
    }),
  ),
});

type Baseline = {
  readonly schemaVersion: 1;
  readonly metrics: ReadonlyMap<string, number>;
};
type SarifResult = z.infer<typeof ResultSchema>;
type Suppression = z.infer<typeof SuppressionSchema>;
type EvaluationResult = {
  readonly measured: Map<string, number>;
  readonly failures: string[];
  readonly allowlistedSuppressions: number;
};

const byCodePoint = (a: string, b: string): number =>
  a < b ? -1 : a > b ? 1 : 0;

const ruleFromKey = (key: string): string => key.split("|", 1)[0] ?? key;

const isWorse = (rule: string, actual: number, allowed: number): boolean =>
  METRIC_DIRECTIONS.get(rule) === "min" ? actual < allowed : actual > allowed;

const isBetter = (rule: string, actual: number, allowed: number): boolean =>
  METRIC_DIRECTIONS.get(rule) === "min" ? actual > allowed : actual < allowed;

function normalizeSarifUri(uri: string, repoRoot: string): string {
  let rawPath = uri;
  if (uri.startsWith("file:")) {
    try {
      rawPath = fileURLToPath(uri);
    } catch {
      rawPath = decodeURIComponent(uri.replace(/^file:\/+/u, "/"));
    }
  }
  const posix = rawPath.replaceAll("\\", "/");
  const rootPosix = repoRoot.replaceAll("\\", "/").replace(/\/+$/u, "");
  if (posix.startsWith(`${rootPosix}/`))
    return posix.slice(rootPosix.length + 1);
  const idx = posix.indexOf("/packages/");
  return idx === -1 ? posix : posix.slice(idx + 1);
}

const isAllowlisted = (ruleId: string, list: readonly Suppression[]): boolean =>
  ruleId === ALLOWLISTED_RULE &&
  list.length > 0 &&
  list.every(
    (item) =>
      item.properties?.suppressionType?.includes(ALLOWLISTED_TOKEN) === true,
  );

const describeSuppression = (item: Suppression): string =>
  item.properties?.suppressionType ??
  item.justification ??
  item.kind ??
  "unknown";

function recordMetricResult(
  result: SarifResult,
  file: string,
  state: EvaluationResult,
): void {
  if (result.level !== "warning" && result.level !== "error") return;
  if (!METRIC_DIRECTIONS.has(result.ruleId)) {
    state.failures.push(
      `Unexpected ${result.level} ${result.ruleId} in ${file}: ${result.message.text}`,
    );
    return;
  }
  const groups = METRIC_MESSAGE.exec(result.message.text)?.groups;
  if (groups?.["symbol"] === undefined || groups["value"] === undefined) {
    state.failures.push(
      `Unrecognized ${result.ruleId} message in ${file}: ${result.message.text}`,
    );
    return;
  }
  const key = `${result.ruleId}|${file}|${groups["symbol"]}`;
  const value = Number(groups["value"]);
  const existing = state.measured.get(key);
  if (existing !== undefined) {
    state.failures.push(
      `Duplicate metric key ${key} (values ${String(existing)} and ${String(value)})`,
    );
    return;
  }
  state.measured.set(key, value);
}

function recordResult(
  result: SarifResult,
  repoRoot: string,
  state: EvaluationResult,
): number {
  const uri =
    result.locations?.[0]?.physicalLocation?.artifactLocation?.uri ??
    "<unknown>";
  const file = normalizeSarifUri(uri, repoRoot);
  const suppressions = result.suppressions;
  if (suppressions !== undefined && suppressions.length > 0) {
    if (isAllowlisted(result.ruleId, suppressions)) return 1;
    state.failures.push(
      `Disallowed SARIF suppression on ${result.ruleId} in ${file}: ${suppressions.map((entry) => describeSuppression(entry)).join(", ")}`,
    );
    return 0;
  }
  recordMetricResult(result, file, state);
  return 0;
}

const compareKey = (
  key: string,
  allowed: number | undefined,
  actual: number | undefined,
): string | undefined => {
  if (allowed === undefined && actual !== undefined)
    return `New .NET metric finding ${key}: ${String(actual)}`;
  if (allowed !== undefined && actual === undefined)
    return `Baselined .NET metric finding ${key} (was ${String(allowed)}) is no longer reported; run \`bun run dotnet-metrics-ratchet -- --update\` to tighten the baseline.`;
  if (allowed === undefined || actual === undefined) return undefined;
  const rule = ruleFromKey(key);
  if (isWorse(rule, actual, allowed))
    return `Regression on ${key}: measured ${String(actual)}, baseline allows ${String(allowed)}.`;
  if (isBetter(rule, actual, allowed))
    return `Improvement on ${key}: measured ${String(actual)} (baseline ${String(allowed)}); run \`bun run dotnet-metrics-ratchet -- --update\` to tighten the baseline.`;
  return undefined;
};

function parseBaseline(raw: unknown): Baseline {
  const parsed = BaselineSchema.parse(raw);
  return {
    schemaVersion: parsed.schemaVersion,
    metrics: new Map(Object.entries(parsed.metrics)),
  };
}

function serializeBaseline(metrics: ReadonlyMap<string, number>): string {
  const sorted = [...metrics.entries()].sort(([a], [b]) => byCodePoint(a, b));
  return `${JSON.stringify({ schemaVersion: 1, metrics: Object.fromEntries(sorted) }, null, 2)}\n`;
}

function compareBaselinesAgainstMergeBase(
  previous: Baseline,
  current: Baseline,
): string[] {
  const failures: string[] = [];
  for (const [key, value] of current.metrics) {
    const prev = previous.metrics.get(key);
    if (prev === undefined) {
      failures.push(
        `Baseline added new entry ${key}: ${String(value)} compared to merge base.`,
      );
    } else if (isWorse(ruleFromKey(key), value, prev)) {
      failures.push(
        `Baseline loosened ${key} from ${String(prev)} to ${String(value)} compared to merge base.`,
      );
    }
  }
  return failures;
}

function evaluateSarifDocuments(
  documents: readonly unknown[],
  baseline: Baseline,
  repoRoot: string,
): EvaluationResult {
  const state: EvaluationResult = {
    measured: new Map(),
    failures: [],
    allowlistedSuppressions: 0,
  };
  const results = documents.flatMap((doc) =>
    SarifSchema.parse(doc).runs.flatMap((run) => run.results ?? []),
  );
  let allowlisted = 0;
  for (const result of results) {
    allowlisted += recordResult(result, repoRoot, state);
  }
  const keys = [
    ...new Set([...baseline.metrics.keys(), ...state.measured.keys()]),
  ].sort(byCodePoint);
  for (const key of keys) {
    const msg = compareKey(
      key,
      baseline.metrics.get(key),
      state.measured.get(key),
    );
    if (msg !== undefined) state.failures.push(msg);
  }
  return { ...state, allowlistedSuppressions: allowlisted };
}

function runGit(repoRoot: string, args: readonly string[]) {
  const res = Bun.spawnSync(["git", ...args], {
    cwd: repoRoot,
    stdout: "pipe",
    stderr: "pipe",
    windowsHide: true,
  });
  return {
    exitCode: res.exitCode,
    stdout: new TextDecoder().decode(res.stdout),
    stderr: new TextDecoder().decode(res.stderr),
  };
}

const MISSING_BASE_RE =
  /does not exist in|exists on disk, but not in|path .* does not exist/u;

function loadMergeBaseBaseline(repoRoot: string): Baseline | undefined {
  const rawBase = Bun.env["CI_CHANGED_BASE"]?.trim();
  const baseRef =
    rawBase !== undefined && rawBase.length > 0 ? rawBase : "origin/main";
  const rev = runGit(repoRoot, [
    "rev-parse",
    "--verify",
    `${baseRef}^{commit}`,
  ]);
  if (rev.exitCode !== 0) {
    throw new Error(
      `dotnet-metrics-ratchet: could not resolve base ref '${baseRef}': ${rev.stderr.trim()}`,
    );
  }
  const show = runGit(repoRoot, ["show", `${baseRef}:${BASELINE_REL_PATH}`]);
  if (show.exitCode !== 0) {
    if (MISSING_BASE_RE.test(show.stderr)) return undefined;
    throw new Error(
      `dotnet-metrics-ratchet: could not read ${BASELINE_REL_PATH} at ${baseRef}: ${show.stderr.trim()}`,
    );
  }
  return parseBaseline(JSON.parse(show.stdout));
}

async function discoverPortableSarifPaths(repoRoot: string): Promise<string[]> {
  const manifestPath = path.join(repoRoot, TASKNOTES_PROJECTS_REL_PATH);
  const manifest = ProjectsSchema.parse(await Bun.file(manifestPath).json());
  const pkgRoot = path.dirname(manifestPath);
  return manifest.projects
    .filter((p) => p.classification.startsWith("portable"))
    .map((p) => {
      const csproj = path.join(pkgRoot, p.path);
      return path.join(
        path.dirname(csproj),
        "obj",
        `${path.basename(csproj, ".csproj")}.sarif`,
      );
    })
    .sort(byCodePoint);
}

const HARD_PREFIXES = [
  "Disallowed SARIF suppression",
  "Unexpected ",
  "Unrecognized ",
  "Duplicate metric key",
] as const;
const REGRESSION_PREFIXES = [
  "New .NET metric finding",
  "Regression on ",
] as const;

async function runUpdateMode(
  baselinePath: string,
  evaluation: EvaluationResult,
  allowIncrease: boolean,
): Promise<void> {
  const blocking = evaluation.failures.filter(
    (msg) =>
      HARD_PREFIXES.some((p) => msg.startsWith(p)) ||
      (!allowIncrease && REGRESSION_PREFIXES.some((p) => msg.startsWith(p))),
  );
  if (blocking.length > 0)
    throw new Error(
      `dotnet-metrics-ratchet --update refused:\n\n${blocking.map((i) => `- ${i}`).join("\n")}`,
    );
  await Bun.write(baselinePath, serializeBaseline(evaluation.measured));
  console.log(
    `dotnet-metrics-ratchet: wrote ${BASELINE_REL_PATH} (${String(evaluation.measured.size)} baselined warnings, ${String(evaluation.allowlistedSuppressions)} allowlisted suppressions).`,
  );
}

async function main(): Promise<void> {
  const repoRoot = path.resolve(import.meta.dir, "../../..");
  const update = Bun.argv.includes("--update");
  const allowIncrease = Bun.argv.includes("--allow-increase");
  if (allowIncrease && !update) {
    throw new Error(
      "dotnet-metrics-ratchet: --allow-increase requires --update",
    );
  }
  const sarifPaths = await discoverPortableSarifPaths(repoRoot);
  const documents = await Promise.all(
    sarifPaths.map(async (sarifPath): Promise<unknown> => {
      const file = Bun.file(sarifPath);
      if (!(await file.exists())) {
        throw new Error(
          `Missing required SARIF artifact ${path.relative(repoRoot, sarifPath)}. Run \`bunx turbo run build --filter=tasknotes-windows\` first.`,
        );
      }
      const parsed: unknown = await file.json();
      return parsed;
    }),
  );
  const baselinePath = path.join(repoRoot, BASELINE_REL_PATH);
  const baselineFile = Bun.file(baselinePath);
  const baseline: Baseline = (await baselineFile.exists())
    ? parseBaseline(await baselineFile.json())
    : { schemaVersion: 1, metrics: new Map() };
  const evaluation = evaluateSarifDocuments(documents, baseline, repoRoot);
  if (update) {
    await runUpdateMode(baselinePath, evaluation, allowIncrease);
    return;
  }
  const mergeBase = loadMergeBaseBaseline(repoRoot);
  const failures = [
    ...(mergeBase === undefined
      ? []
      : compareBaselinesAgainstMergeBase(mergeBase, baseline)),
    ...evaluation.failures,
  ];
  if (failures.length > 0)
    throw new Error(
      `dotnet-metrics-ratchet failed (${String(failures.length)} issue(s)):\n\n${failures.map((i) => `- ${i}`).join("\n")}`,
    );
  console.log(
    `dotnet-metrics-ratchet: passed (${String(sarifPaths.length)} projects, ${String(evaluation.measured.size)} baselined warnings, ${String(evaluation.allowlistedSuppressions)} allowlisted suppressions).`,
  );
}

/** Internal helpers exposed as one object for unit tests. */
export const dotnetMetrics = {
  parseBaseline,
  serializeBaseline,
  compareBaselinesAgainstMergeBase,
  evaluateSarifDocuments,
};

if (import.meta.main) await main();
