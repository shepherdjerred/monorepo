#!/usr/bin/env bun
/**
 * Coverage ratchet: a workspace's merged coverage may not fall.
 *
 * `.coverage-baseline.json` holds each workspace's lines and functions
 * percentages at one decimal, floored. The merged figure of all of the
 * workspace's `ci` tier steps, over its own files only, fails when it drops
 * more than {@link TOLERANCE_POINTS} below the baseline.
 *
 *   bun scripts/tools/coverage-ratchet.ts [--filter=<package>]...
 *   bun scripts/tools/coverage-ratchet.ts --update --filter=<package>...
 *   bun scripts/tools/coverage-ratchet.ts --update --filter=<package> --lines=<n> [--functions=<n>]
 *
 * The first two read the reports a previous `bun run verify:coverage` wrote.
 * The third takes the figures from the command line, as a failed check prints
 * them: the nightly runs on Linux, and a macOS run can measure more, because
 * tests that need macOS run there. `--update`
 * raises a baseline to the measured figure and adds a new workspace. A figure
 * that is lower but within the tolerance keeps its baseline. A larger drop is
 * refused unless the entry carries a `reason`; that reason is dropped again by
 * the next update that lowers nothing.
 *
 * `bun run check-coverage-baseline` checks the file itself on pull requests.
 */
import path from "node:path";
import { parseArgs } from "node:util";
import { z } from "zod";
import {
  BASELINE_FILE,
  type BaselineEntry,
  type CoverageBaseline,
  METRICS,
  readCoverageBaseline,
  recordCommand,
} from "../lib/lcov/baseline.ts";
import { type Measurement, packageMeasurer } from "../lib/lcov/measure.ts";

const TOLERANCE_POINTS = 0.5;

type MeasuredCoverage = Extract<
  Measurement,
  { readonly status: "measured" }
>["measured"];

/** One decimal, rounded down, so a baseline never claims more than measured. */
export function floorToTenth(percent: number): number {
  return Math.floor(percent * 10 + 1e-9) / 10;
}

function describe(measured: MeasuredCoverage, entry: BaselineEntry): string {
  return METRICS.flatMap((metric) => {
    const [now, before] = [measured[metric], entry[metric]];
    return now === undefined && before === undefined
      ? []
      : [
          `${metric} ${now === undefined ? "not measured" : `${now.toFixed(2)}%`} (baseline ${before?.toFixed(1) ?? "none"})`,
        ];
  }).join(", ");
}

/** Below the baseline by more than the tolerance, or no longer measured. */
function fell(now: number | undefined, before: number | undefined): boolean {
  if (before === undefined) return false;
  return now === undefined || now < before - TOLERANCE_POINTS;
}

/** Records exactly these figures, so accepting a nightly's drop needs no rerun. */
function acceptCommand(
  packageName: string,
  measured: MeasuredCoverage,
): string {
  const figures = METRICS.flatMap((metric) => {
    const now = measured[metric];
    return now === undefined ? [] : [`--${metric}=${now.toFixed(2)}`];
  });
  return `bun scripts/tools/coverage-ratchet.ts --update --filter=${packageName} ${figures.join(" ")}`;
}

/** Fails when any metric is more than the tolerance below its baseline. */
function compareWithBaseline(
  packageName: string,
  measured: MeasuredCoverage,
  entry: BaselineEntry,
): { readonly ok: boolean; readonly message: string } {
  return METRICS.some((metric) => fell(measured[metric], entry[metric]))
    ? {
        ok: false,
        message: [
          `${packageName}: coverage fell more than ${String(TOLERANCE_POINTS)} points below its baseline: ${describe(measured, entry)}`,
          `  Add tests for what is uncovered, or accept the lower figure: set "reason" in the ${packageName} entry of ${BASELINE_FILE} to why it fell, then run:`,
          `    ${acceptCommand(packageName, measured)}`,
        ].join("\n"),
      }
    : { ok: true, message: `${packageName}: ${describe(measured, entry)}` };
}

/**
 * The entry `--update` writes. Raising needs nothing, and a drop inside the
 * tolerance keeps the baseline, so noise in one metric never blocks raising
 * the other. A larger drop needs a `reason` in the current entry.
 */
function updatedBaselineEntry(
  packageName: string,
  measured: MeasuredCoverage,
  entry: BaselineEntry | undefined,
):
  | { readonly ok: true; readonly entry: BaselineEntry }
  | { readonly ok: false; readonly message: string } {
  const lowered = METRICS.filter((metric) =>
    fell(measured[metric], entry?.[metric]),
  );
  const next = (metric: (typeof METRICS)[number]): number | undefined => {
    const now = measured[metric];
    if (now === undefined) return undefined;
    const figure = floorToTenth(now);
    return lowered.includes(metric)
      ? figure
      : Math.max(figure, entry?.[metric] ?? 0);
  };
  const functions = next("functions");
  const updated = {
    lines: next("lines") ?? 0,
    ...(functions === undefined ? {} : { functions }),
  };
  if (lowered.length === 0) return { ok: true, entry: updated };
  if (entry?.reason === undefined) {
    const changes = lowered.map(
      (metric) =>
        `${metric} ${entry?.[metric]?.toFixed(1) ?? "none"} -> ${updated[metric]?.toFixed(1) ?? "none"}`,
    );
    return {
      ok: false,
      message: `${packageName}: refusing to lower ${changes.join(", ")}; add a "reason" to its entry in ${BASELINE_FILE} to lower it`,
    };
  }
  return { ok: true, entry: { ...updated, reason: entry.reason } };
}

async function writeCoverageBaseline(
  repositoryRoot: string,
  baseline: CoverageBaseline,
): Promise<void> {
  const workspaces = Object.fromEntries(
    Object.entries(baseline.workspaces).sort(([a], [b]) => a.localeCompare(b)),
  );
  await Bun.write(
    path.join(repositoryRoot, BASELINE_FILE),
    `${JSON.stringify({ ...baseline, workspaces }, null, 2)}\n`,
  );
}

function unmeasuredMessage(
  packageName: string,
  measurement: Exclude<Measurement, { readonly status: "measured" }>,
): string {
  switch (measurement.status) {
    case "incomplete":
      return `${packageName}: merged coverage cannot be measured; missing ${measurement.reports.join(", ")}`;
    case "empty":
      return `${packageName}: merged coverage cannot be measured; no line of the workspace's own files in ${measurement.reports.join(", ")}`;
    case "unmeasured":
      return `${packageName}: no ci tier step measures coverage; run bun run check-coverage-baseline`;
    case "absent":
      return `${packageName}: no coverage reports; run bun run verify:coverage -- --filter=${packageName}`;
  }
}

type RatchetResult = {
  readonly ok: boolean;
  readonly messages: readonly string[];
  /** Packages that failed, each explained by one of `messages`. */
  readonly failed: readonly string[];
};

type Verdict =
  | { readonly status: "ok" | "failed"; readonly message: string }
  | { readonly status: "skipped" };

function judgeWorkspace(
  packageName: string,
  entry: BaselineEntry,
  measurement: Measurement,
  requireAll: boolean,
): Verdict {
  if (!requireAll && measurement.status === "absent") {
    return { status: "skipped" };
  }
  if (measurement.status !== "measured") {
    return {
      status: "failed",
      message: unmeasuredMessage(packageName, measurement),
    };
  }
  const { ok, message } = compareWithBaseline(
    packageName,
    measurement.measured,
    entry,
  );
  return { status: ok ? "ok" : "failed", message };
}

/**
 * Check baseline workspaces against their reports. Only reports written at
 * or after `sinceMs` count. With `requireAll`, every selected workspace must
 * have all its reports; otherwise a workspace with none was not part of the
 * run and is only counted, while one with only some is still an error. An
 * exempt workspace fails when its reports turn out to measure it.
 */
export async function checkCoverageRatchet(options: {
  readonly repositoryRoot: string;
  readonly sinceMs: number;
  readonly requireAll: boolean;
  readonly packages?: readonly string[];
}): Promise<RatchetResult> {
  const { repositoryRoot, sinceMs, requireAll, packages } = options;
  const baseline = await readCoverageBaseline(repositoryRoot);
  const measure = await packageMeasurer(repositoryRoot, sinceMs);
  const messages: string[] = [];
  const failed: string[] = [];
  let skipped = 0;
  for (const packageName of packages ?? Object.keys(baseline.workspaces)) {
    const entry = baseline.workspaces[packageName];
    if (entry === undefined) {
      throw new Error(`${packageName} has no entry in ${BASELINE_FILE}`);
    }
    const verdict = judgeWorkspace(
      packageName,
      entry,
      await measure(packageName),
      requireAll,
    );
    if (verdict.status === "skipped") {
      skipped += 1;
      continue;
    }
    if (verdict.status === "failed") failed.push(packageName);
    messages.push(verdict.message);
  }
  const exempt = packages === undefined ? Object.keys(baseline.exemptions) : [];
  for (const packageName of exempt) {
    const { status } = await measure(packageName);
    if (status !== "measured") continue;
    failed.push(packageName);
    messages.push(
      `${packageName}: exempt in ${BASELINE_FILE} as having nothing to measure, but its reports do measure it; remove the exemption, then run:\n    ${recordCommand(packageName)}`,
    );
  }
  if (skipped > 0) {
    messages.push(
      `${String(skipped)} other workspaces were not part of this run and were not checked`,
    );
  }
  return { ok: failed.length === 0, messages, failed };
}

/**
 * Write the figures for `packages`, measured from their reports or given for
 * one package; nothing is written on a refusal.
 */
export async function updateCoverageBaseline(options: {
  readonly repositoryRoot: string;
  readonly packages: readonly string[];
  readonly figures?: MeasuredCoverage | undefined;
}): Promise<RatchetResult> {
  const { figures, packages } = options;
  if (packages.length === 0 || (figures && packages.length > 1)) {
    const needs = figures === undefined ? "" : "exactly one ";
    return {
      ok: false,
      messages: [`--update needs ${needs}--filter=<package>`],
      failed: [],
    };
  }
  const baseline = await readCoverageBaseline(options.repositoryRoot);
  const measure = await packageMeasurer(options.repositoryRoot, 0);
  const workspaces = { ...baseline.workspaces };
  const messages: string[] = [];
  const failed: string[] = [];
  for (const packageName of packages) {
    const measurement: Measurement =
      figures === undefined
        ? await measure(packageName)
        : { status: "measured", measured: figures };
    if (measurement.status !== "measured") {
      failed.push(packageName);
      messages.push(unmeasuredMessage(packageName, measurement));
      continue;
    }
    const result = updatedBaselineEntry(
      packageName,
      measurement.measured,
      workspaces[packageName],
    );
    if (!result.ok) {
      failed.push(packageName);
      messages.push(result.message);
      continue;
    }
    workspaces[packageName] = result.entry;
    messages.push(
      `${packageName}: baseline ${METRICS.flatMap((metric) => {
        const figure = result.entry[metric];
        return figure === undefined ? [] : [`${metric} ${figure.toFixed(1)}`];
      }).join(", ")}`,
    );
  }
  const ok = failed.length === 0;
  if (ok) {
    await writeCoverageBaseline(options.repositoryRoot, {
      ...baseline,
      workspaces,
    });
  }
  return { ok, messages, failed };
}

const PercentArgument = z.coerce.number().min(0).max(100);

export function parseRatchetArguments(argv: readonly string[]): {
  readonly update: boolean;
  readonly packages: string[];
  readonly figures: MeasuredCoverage | undefined;
} {
  const { values } = parseArgs({
    args: [...argv],
    options: {
      update: { type: "boolean", default: false },
      filter: { type: "string", multiple: true, default: [] },
      lines: { type: "string" },
      functions: { type: "string" },
    },
  });
  const { update, filter: packages } = values;
  const [lines, functions] = [values.lines, values.functions].map((value) =>
    value === undefined ? undefined : PercentArgument.parse(value),
  );
  if (lines === undefined) {
    if (functions === undefined)
      return { update, packages, figures: undefined };
    throw new Error("--functions needs --lines");
  }
  if (!update) throw new Error("--lines needs --update");
  return { update, packages, figures: { lines, functions } };
}

async function main(): Promise<number> {
  const repositoryRoot = path.resolve(import.meta.dir, "..", "..");
  const { update, packages, figures } = parseRatchetArguments(
    process.argv.slice(2),
  );
  const result = update
    ? await updateCoverageBaseline({ repositoryRoot, packages, figures })
    : await checkCoverageRatchet({
        repositoryRoot,
        sinceMs: 0,
        requireAll: true,
        ...(packages.length === 0 ? {} : { packages }),
      });
  for (const message of result.messages) console.log(message);
  if (update && !figures && result.ok && process.platform !== "linux") {
    console.log(
      `Measured on ${process.platform}; the nightly measures on Linux. If it reports less, run the command it prints.`,
    );
  }
  return result.ok ? 0 : 1;
}

if (import.meta.main) process.exitCode = await main();
