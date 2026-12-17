#!/usr/bin/env bun
/**
 * Coverage ratchet: a workspace's merged coverage may not fall.
 *
 * `.coverage-baseline.json` holds each listed workspace's lines and functions
 * percentages at one decimal, floored. The merged figure of all of the
 * workspace's `ci` tier steps, over its own files only, fails when it drops
 * more than {@link TOLERANCE_POINTS} below the baseline.
 *
 *   bun scripts/tools/coverage-ratchet.ts [--filter=<package>]...
 *   bun scripts/tools/coverage-ratchet.ts --update --filter=<package>...
 *
 * Both read the reports a previous `bun run verify:coverage` wrote. `--update`
 * raises a baseline to the measured figure. It refuses to lower one unless
 * the entry carries a `reason`; that reason is dropped again by the next
 * update that lowers nothing.
 */
import path from "node:path";
import { z } from "zod";
import {
  type CoverageTotals,
  coveragePercent,
  measureWorkspaceCoverage,
  requiredCoverageReports,
  writtenSince,
} from "../lib/lcov/merge.ts";
import { workspaceDirectories } from "../ci/test-manifest-schema.ts";

export const BASELINE_FILE = ".coverage-baseline.json";
export const TOLERANCE_POINTS = 0.5;

const METRICS = ["lines", "functions"] as const;
type Metric = (typeof METRICS)[number];

const PercentSchema = z
  .number()
  .min(0)
  .max(100)
  .refine((value) => Math.round(value * 10) / 10 === value, {
    message: "must have at most one decimal",
  });

const BaselineEntrySchema = z
  .object({
    lines: PercentSchema,
    functions: PercentSchema,
    reason: z.string().trim().min(1).optional(),
  })
  .strict();

export const CoverageBaselineSchema = z
  .object({ workspaces: z.record(z.string().min(1), BaselineEntrySchema) })
  .strict();

export type BaselineEntry = z.infer<typeof BaselineEntrySchema>;
export type CoverageBaseline = z.infer<typeof CoverageBaselineSchema>;
export type MeasuredCoverage = Readonly<Record<Metric, number>>;

/** One decimal, rounded down, so a baseline never claims more than measured. */
export function floorToTenth(percent: number): number {
  return Math.floor(percent * 10 + 1e-9) / 10;
}

export function measuredPercentages(totals: CoverageTotals): MeasuredCoverage {
  return {
    lines: coveragePercent(totals.lines),
    functions: coveragePercent(totals.functions),
  };
}

function describe(measured: MeasuredCoverage, entry: BaselineEntry): string {
  return METRICS.map(
    (metric) =>
      `${metric} ${measured[metric].toFixed(2)}% (baseline ${entry[metric].toFixed(1)})`,
  ).join(", ");
}

/** Fails when any metric is more than the tolerance below its baseline. */
export function compareWithBaseline(
  packageName: string,
  measured: MeasuredCoverage,
  entry: BaselineEntry,
): { readonly ok: boolean; readonly message: string } {
  const fallen = METRICS.filter(
    (metric) => measured[metric] < entry[metric] - TOLERANCE_POINTS,
  );
  return fallen.length === 0
    ? { ok: true, message: `${packageName}: ${describe(measured, entry)}` }
    : {
        ok: false,
        message: `${packageName}: coverage fell more than ${String(TOLERANCE_POINTS)} points below its baseline: ${describe(measured, entry)}`,
      };
}

/**
 * The entry `--update` writes. Raising needs nothing; lowering any metric
 * needs a `reason` in the current entry.
 */
export function updatedBaselineEntry(
  packageName: string,
  measured: MeasuredCoverage,
  entry: BaselineEntry | undefined,
):
  | { readonly ok: true; readonly entry: BaselineEntry }
  | { readonly ok: false; readonly message: string } {
  const next = {
    lines: floorToTenth(measured.lines),
    functions: floorToTenth(measured.functions),
  };
  if (entry === undefined) return { ok: true, entry: next };
  const lowered = METRICS.filter((metric) => next[metric] < entry[metric]);
  if (lowered.length === 0) return { ok: true, entry: next };
  if (entry.reason === undefined) {
    return {
      ok: false,
      message: `${packageName}: refusing to lower ${lowered
        .map(
          (metric) =>
            `${metric} ${entry[metric].toFixed(1)} -> ${next[metric].toFixed(1)}`,
        )
        .join(
          ", ",
        )}; add a "reason" to its entry in ${BASELINE_FILE} to lower it`,
    };
  }
  return { ok: true, entry: { ...next, reason: entry.reason } };
}

export async function readCoverageBaseline(
  repositoryRoot: string,
): Promise<CoverageBaseline> {
  return CoverageBaselineSchema.parse(
    await Bun.file(path.join(repositoryRoot, BASELINE_FILE)).json(),
  );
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
    `${JSON.stringify({ workspaces }, null, 2)}\n`,
  );
}

const PackageNameSchema = z.object({ name: z.string().min(1) }).loose();

/** Package name to workspace directory, for every root workspace. */
async function workspaceIndex(
  repositoryRoot: string,
): Promise<{ byPackage: Map<string, string>; directories: string[] }> {
  const directories = await workspaceDirectories(repositoryRoot);
  const byPackage = new Map<string, string>();
  for (const directory of directories) {
    const manifest = Bun.file(
      path.join(repositoryRoot, directory, "package.json"),
    );
    if (!(await manifest.exists())) continue;
    byPackage.set(
      PackageNameSchema.parse(await manifest.json()).name,
      directory,
    );
  }
  return { byPackage, directories };
}

type Measurement =
  | { readonly status: "measured"; readonly measured: MeasuredCoverage }
  | { readonly status: "absent" }
  | { readonly status: "incomplete"; readonly missing: readonly string[] };

async function measurePackage(
  repositoryRoot: string,
  index: { byPackage: Map<string, string>; directories: string[] },
  packageName: string,
  sinceMs: number,
): Promise<Measurement> {
  const directory = index.byPackage.get(packageName);
  if (directory === undefined) {
    throw new Error(`${packageName} is not a workspace of this repository`);
  }
  const reports = await requiredCoverageReports(repositoryRoot, directory);
  const fresh = await Promise.all(
    reports.map((report) => writtenSince(report, sinceMs)),
  );
  const missing = reports.filter((_, position) => fresh[position] !== true);
  if (missing.length === reports.length) return { status: "absent" };
  if (missing.length > 0) {
    return {
      status: "incomplete",
      missing: missing.map((report) => path.relative(repositoryRoot, report)),
    };
  }
  const totals = await measureWorkspaceCoverage({
    workspaceRoot: path.join(repositoryRoot, directory),
    nestedWorkspaces: index.directories
      .filter((other) => other.startsWith(`${directory}/`))
      .map((other) => other.slice(directory.length + 1)),
    reports,
  });
  return { status: "measured", measured: measuredPercentages(totals) };
}

function missingMessage(packageName: string, measurement: Measurement): string {
  return measurement.status === "incomplete"
    ? `${packageName}: merged coverage cannot be measured; missing ${measurement.missing.join(", ")}`
    : `${packageName}: no coverage reports; run bun run verify:coverage -- --filter=${packageName}`;
}

export type RatchetResult = {
  readonly ok: boolean;
  readonly messages: readonly string[];
};

/**
 * Check baseline workspaces against their reports. Only reports written at
 * or after `sinceMs` count. With `requireAll`, every selected workspace must
 * have all its reports; otherwise a workspace with none was not part of the
 * run and is skipped, while one with only some is still an error.
 */
export async function checkCoverageRatchet(options: {
  readonly repositoryRoot: string;
  readonly sinceMs: number;
  readonly requireAll: boolean;
  readonly packages?: readonly string[];
}): Promise<RatchetResult> {
  const baseline = await readCoverageBaseline(options.repositoryRoot);
  const index = await workspaceIndex(options.repositoryRoot);
  const messages: string[] = [];
  let ok = true;
  for (const packageName of options.packages ??
    Object.keys(baseline.workspaces)) {
    const entry = baseline.workspaces[packageName];
    if (entry === undefined) {
      throw new Error(`${packageName} has no entry in ${BASELINE_FILE}`);
    }
    const measurement = await measurePackage(
      options.repositoryRoot,
      index,
      packageName,
      options.sinceMs,
    );
    if (measurement.status === "absent" && !options.requireAll) {
      messages.push(`${packageName}: not part of this run, not checked`);
    } else if (measurement.status === "measured") {
      const result = compareWithBaseline(
        packageName,
        measurement.measured,
        entry,
      );
      ok &&= result.ok;
      messages.push(result.message);
    } else {
      ok = false;
      messages.push(missingMessage(packageName, measurement));
    }
  }
  return { ok, messages };
}

/** Write measured figures for `packages`; nothing is written on a refusal. */
export async function updateCoverageBaseline(options: {
  readonly repositoryRoot: string;
  readonly packages: readonly string[];
}): Promise<RatchetResult> {
  if (options.packages.length === 0) {
    return { ok: false, messages: ["--update needs --filter=<package>"] };
  }
  const baseline = await readCoverageBaseline(options.repositoryRoot);
  const index = await workspaceIndex(options.repositoryRoot);
  const workspaces = { ...baseline.workspaces };
  const messages: string[] = [];
  let ok = true;
  for (const packageName of options.packages) {
    const measurement = await measurePackage(
      options.repositoryRoot,
      index,
      packageName,
      0,
    );
    if (measurement.status !== "measured") {
      ok = false;
      messages.push(missingMessage(packageName, measurement));
      continue;
    }
    const result = updatedBaselineEntry(
      packageName,
      measurement.measured,
      workspaces[packageName],
    );
    if (!result.ok) {
      ok = false;
      messages.push(result.message);
      continue;
    }
    workspaces[packageName] = result.entry;
    messages.push(
      `${packageName}: baseline lines ${result.entry.lines.toFixed(1)}, functions ${result.entry.functions.toFixed(1)}`,
    );
  }
  if (ok) await writeCoverageBaseline(options.repositoryRoot, { workspaces });
  return { ok, messages };
}

export function parseRatchetArguments(argv: readonly string[]): {
  readonly update: boolean;
  readonly packages: string[];
} {
  const packages: string[] = [];
  let update = false;
  for (let position = 0; position < argv.length; position++) {
    const argument = argv[position];
    if (argument === "--update") update = true;
    else if (argument?.startsWith("--filter=") === true)
      packages.push(argument.slice("--filter=".length));
    else if (argument === "--filter" && argv[position + 1] !== undefined) {
      position += 1;
      packages.push(argv[position] ?? "");
    } else throw new Error(`Unknown argument: ${argument ?? ""}`);
  }
  return { update, packages };
}

async function main(): Promise<number> {
  const repositoryRoot = path.resolve(import.meta.dir, "..", "..");
  const { update, packages } = parseRatchetArguments(process.argv.slice(2));
  const result = update
    ? await updateCoverageBaseline({ repositoryRoot, packages })
    : await checkCoverageRatchet({
        repositoryRoot,
        sinceMs: 0,
        requireAll: true,
        ...(packages.length === 0 ? {} : { packages }),
      });
  for (const message of result.messages) console.log(message);
  return result.ok ? 0 : 1;
}

if (import.meta.main) process.exitCode = await main();
