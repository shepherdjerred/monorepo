/**
 * Shrink-only Squawk DDL migration lint ratchet for PostgreSQL Prisma migrations.
 *
 * Runs `squawk --assume-in-transaction --pg-version=18.0 --reporter=json`
 * across all tracked PostgreSQL Prisma migration SQL files (excluding
 * `sandbox/` and SQLite schemas). Pre-existing historical migrations are
 * recorded in `config/prisma-squawk-baseline.json` by `(file, rule_name) -> count`
 * so historical applied migrations never need to be edited while every new
 * PostgreSQL migration is linted strictly.
 */

import path from "node:path";
import { z } from "zod";

export const SQUAWK_BASELINE_PATH = "config/prisma-squawk-baseline.json";
export const SQUAWK_PG_VERSION = "18.0";

const SquawkFindingSchema = z.object({
  file: z.string(),
  line: z.number().int(),
  column: z.number().int(),
  level: z.string(),
  message: z.string(),
  help: z.string().nullable().optional(),
  rule_name: z.string(),
});

const SquawkOutputSchema = z.array(SquawkFindingSchema);

const SquawkBaselineSchema = z.strictObject({
  files: z.record(
    z.string(),
    z.record(z.string(), z.number().int().positive()),
  ),
});

export type SquawkFinding = z.infer<typeof SquawkFindingSchema>;
export type SquawkBaselineMap = Record<string, Record<string, number>>;

export type SquawkRegression = {
  readonly file: string;
  readonly rule: string;
  readonly baselineCount: number;
  readonly actualCount: number;
  readonly sampleFindings: readonly SquawkFinding[];
};

export type SquawkStaleEntry = {
  readonly file: string;
  readonly rule: string;
  readonly baselineCount: number;
  readonly actualCount: number;
};

export type SquawkRatchetResult = {
  readonly regressions: readonly SquawkRegression[];
  readonly staleEntries: readonly SquawkStaleEntry[];
};

/** Resolves the workspace root `squawk` binary installed via `squawk-cli`. */
export async function squawkBinary(
  repoRoot: string,
  platform: NodeJS.Platform = process.platform,
): Promise<string> {
  const name = platform === "win32" ? "squawk.exe" : "squawk";
  const binary = path.join(repoRoot, "node_modules", ".bin", name);
  if (!(await Bun.file(binary).exists())) {
    throw new Error(
      `${binary} is missing: run \`bun install --frozen-lockfile\`; root package.json must depend on squawk-cli`,
    );
  }
  return binary;
}

/** Selects tracked `.sql` migration files belonging to PostgreSQL Prisma schemas. */
export function selectPostgresMigrations(
  trackedSqlPaths: readonly string[],
  postgresSchemas: readonly string[],
): string[] {
  const migrationPrefixes = postgresSchemas.map((schema) => {
    const normalized = schema.replaceAll("\\", "/");
    return `${path.posix.join(path.posix.dirname(normalized), "migrations")}/`;
  });
  return trackedSqlPaths
    .map((p) => p.replaceAll("\\", "/"))
    .filter(
      (p) =>
        p.endsWith(".sql") &&
        !p.startsWith("sandbox/") &&
        migrationPrefixes.some((prefix) => p.startsWith(prefix)),
    )
    .toSorted();
}

/** Runs `squawk` in JSON mode on the given migration paths relative to `repoRoot`. */
export async function runSquawk(
  repoRoot: string,
  migrationPaths: readonly string[],
): Promise<SquawkFinding[]> {
  if (migrationPaths.length === 0) return [];
  const binary = await squawkBinary(repoRoot);
  const proc = Bun.spawn(
    [
      binary,
      "--assume-in-transaction",
      `--pg-version=${SQUAWK_PG_VERSION}`,
      "--reporter=json",
      ...migrationPaths,
    ],
    {
      cwd: repoRoot,
      windowsHide: true,
      stdout: "pipe",
      stderr: "pipe",
    },
  );
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  const trimmed = stdout.trim();
  if (trimmed === "") {
    if (exitCode !== 0) {
      throw new Error(
        `squawk exited with code ${String(exitCode)} without JSON output: ${stderr.trim()}`,
      );
    }
    return [];
  }
  const findings = SquawkOutputSchema.parse(JSON.parse(trimmed));
  return findings.map((finding) => ({
    ...finding,
    file: finding.file.replaceAll("\\", "/"),
  }));
}

/** Summarizes findings into a canonically sorted `{ file: { rule: count } }` map. */
export function summarizeSquawkFindings(
  findings: readonly SquawkFinding[],
): SquawkBaselineMap {
  const counts = new Map<string, Map<string, number>>();
  for (const finding of findings) {
    const fileMap = counts.get(finding.file) ?? new Map<string, number>();
    fileMap.set(finding.rule_name, (fileMap.get(finding.rule_name) ?? 0) + 1);
    counts.set(finding.file, fileMap);
  }
  const result: SquawkBaselineMap = {};
  for (const file of [...counts.keys()].toSorted()) {
    const fileMap = counts.get(file);
    if (fileMap === undefined) continue;
    const rulesObj: Record<string, number> = {};
    for (const rule of [...fileMap.keys()].toSorted()) {
      const count = fileMap.get(rule);
      if (count !== undefined && count > 0) {
        rulesObj[rule] = count;
      }
    }
    result[file] = rulesObj;
  }
  return result;
}

export function parseSquawkBaseline(text: string): SquawkBaselineMap {
  return SquawkBaselineSchema.parse(JSON.parse(text)).files;
}

export function formatSquawkBaseline(files: SquawkBaselineMap): string {
  const sorted: SquawkBaselineMap = {};
  for (const file of Object.keys(files).toSorted()) {
    const rules = files[file];
    if (rules === undefined) continue;
    const sortedRules: Record<string, number> = {};
    for (const rule of Object.keys(rules).toSorted()) {
      const count = rules[rule];
      if (count !== undefined && count > 0) {
        sortedRules[rule] = count;
      }
    }
    if (Object.keys(sortedRules).length > 0) {
      sorted[file] = sortedRules;
    }
  }
  return `${JSON.stringify({ files: sorted }, null, 2)}\n`;
}

export function evaluateSquawkRatchet(
  findings: readonly SquawkFinding[],
  baseline: SquawkBaselineMap,
): SquawkRatchetResult {
  const actual = summarizeSquawkFindings(findings);
  const findingsByKey = new Map<string, SquawkFinding[]>();
  for (const finding of findings) {
    const key = `${finding.file}\0${finding.rule_name}`;
    const list = findingsByKey.get(key) ?? [];
    list.push(finding);
    findingsByKey.set(key, list);
  }

  const regressions: SquawkRegression[] = [];
  const staleEntries: SquawkStaleEntry[] = [];

  const allFiles = new Set([...Object.keys(actual), ...Object.keys(baseline)]);
  for (const file of [...allFiles].toSorted()) {
    const actualRules = actual[file] ?? {};
    const baselineRules = baseline[file] ?? {};
    const allRules = new Set([
      ...Object.keys(actualRules),
      ...Object.keys(baselineRules),
    ]);
    for (const rule of [...allRules].toSorted()) {
      const actualCount = actualRules[rule] ?? 0;
      const baselineCount = baselineRules[rule] ?? 0;
      if (actualCount > baselineCount) {
        regressions.push({
          file,
          rule,
          baselineCount,
          actualCount,
          sampleFindings: (findingsByKey.get(`${file}\0${rule}`) ?? []).slice(
            0,
            3,
          ),
        });
      } else if (actualCount < baselineCount) {
        staleEntries.push({
          file,
          rule,
          baselineCount,
          actualCount,
        });
      }
    }
  }

  return { regressions, staleEntries };
}
