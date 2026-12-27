import { runAllowExit } from "../../lib/run.ts";

export type ParsedMigration = {
  readonly path: string;
  readonly group: string;
  readonly version: readonly number[];
  readonly versionText: string;
};

const MIGRATION_PATH_RE =
  /^(packages\/the-storm\/plugin\/modules\/[^/]+\/src\/main\/resources\/db\/migration\/[^/]+)\/V(\d+(?:[._]\d+)*)__.+\.sql$/u;

export function parseMigrationPath(filePath: string): ParsedMigration | null {
  const normalized = filePath.replaceAll("\\", "/");
  const match = MIGRATION_PATH_RE.exec(normalized);
  if (match === null) return null;
  const group = match[1];
  const versionText = match[2];
  if (group === undefined || versionText === undefined) return null;
  const segments = versionText.split(/[._]/u).map(Number);
  while (segments.length > 1 && segments.at(-1) === 0) {
    segments.pop();
  }
  return { path: normalized, group, version: segments, versionText };
}

export function compareVersions(
  left: readonly number[],
  right: readonly number[],
): number {
  const maxLength = Math.max(left.length, right.length);
  for (let index = 0; index < maxLength; index += 1) {
    const a = left[index] ?? 0;
    const b = right[index] ?? 0;
    if (a !== b) return a < b ? -1 : 1;
  }
  return 0;
}

function findDuplicateViolations(
  entriesByGroup: ReadonlyMap<string, readonly ParsedMigration[]>,
): string[] {
  const violations: string[] = [];
  for (const [group, entries] of entriesByGroup) {
    const seen = new Map<string, ParsedMigration>();
    for (const entry of entries) {
      const key = entry.version.join(".");
      const existing = seen.get(key);
      if (existing === undefined) {
        seen.set(key, entry);
      } else {
        violations.push(
          `Duplicate Flyway version V${entry.versionText} in ${group}: ${existing.path} and ${entry.path}`,
        );
      }
    }
  }
  return violations;
}

function highestByGroup(
  entriesByGroup: ReadonlyMap<string, readonly ParsedMigration[]>,
): Map<string, ParsedMigration> {
  const maxByGroup = new Map<string, ParsedMigration>();
  for (const [group, entries] of entriesByGroup) {
    let highest = entries[0];
    if (highest === undefined) continue;
    for (const entry of entries.slice(1)) {
      if (compareVersions(entry.version, highest.version) > 0) {
        highest = entry;
      }
    }
    maxByGroup.set(group, highest);
  }
  return maxByGroup;
}

function findOrderViolations(
  current: readonly ParsedMigration[],
  base: readonly ParsedMigration[],
  mergeBaseSet: ReadonlySet<string>,
): string[] {
  const maxByBaseGroup = highestByGroup(groupByDir(base));
  const violations: string[] = [];
  for (const entry of current) {
    if (mergeBaseSet.has(entry.path)) continue;
    const highestOnBase = maxByBaseGroup.get(entry.group);
    if (highestOnBase === undefined) continue;
    if (compareVersions(entry.version, highestOnBase.version) <= 0) {
      violations.push(
        `Out-of-order Flyway migration ${entry.path} (V${entry.versionText}) must sort after base's latest ${highestOnBase.path} (V${highestOnBase.versionText})`,
      );
    }
  }
  return violations;
}

export function findFlywayViolations(input: {
  readonly currentPaths: readonly string[];
  readonly basePaths: readonly string[];
  readonly mergeBasePaths: readonly string[];
}): string[] {
  const current = parseAll(input.currentPaths);
  const base = parseAll(input.basePaths);
  const mergeBaseSet = new Set(
    input.mergeBasePaths.map((p) => p.replaceAll("\\", "/")),
  );
  return [
    ...findDuplicateViolations(groupByDir(current)),
    ...findOrderViolations(current, base, mergeBaseSet),
  ];
}

function parseAll(paths: readonly string[]): ParsedMigration[] {
  const result: ParsedMigration[] = [];
  for (const filePath of paths) {
    const parsed = parseMigrationPath(filePath);
    if (parsed !== null) result.push(parsed);
  }
  return result;
}

function groupByDir(
  entries: readonly ParsedMigration[],
): Map<string, ParsedMigration[]> {
  const map = new Map<string, ParsedMigration[]>();
  for (const entry of entries) {
    const list = map.get(entry.group);
    if (list === undefined) {
      map.set(entry.group, [entry]);
    } else {
      list.push(entry);
    }
  }
  return map;
}

async function gitLines(args: readonly string[]): Promise<string[]> {
  const result = await runAllowExit(["git", ...args], {
    capture: true,
    echoCapturedStdout: false,
  });
  if (result.exitCode !== 0) return [];
  return result.stdout
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
}

async function listMigrationsAtRef(ref: string): Promise<string[]> {
  return gitLines([
    "ls-tree",
    "-r",
    "--name-only",
    ref,
    "--",
    "packages/the-storm/plugin/modules",
  ]);
}

function resolveBaseRef(): string {
  const raw = Bun.env["CI_CHANGED_BASE"]?.trim() ?? "";
  return raw.length > 0 ? raw : "origin/main";
}

async function main(): Promise<void> {
  const currentPaths = await gitLines([
    "ls-files",
    "--cached",
    "--others",
    "--exclude-standard",
    "--",
    "packages/the-storm/plugin/modules",
  ]);
  const baseRef = resolveBaseRef();
  const mergeBaseLines = await gitLines(["merge-base", baseRef, "HEAD"]);
  const mergeBase = mergeBaseLines[0];
  const headLines = await gitLines(["rev-parse", "HEAD"]);
  const head = headLines[0];

  const basePaths =
    mergeBase === undefined ? [] : await listMigrationsAtRef(baseRef);
  let mergeBasePaths: string[];
  if (mergeBase === undefined) {
    mergeBasePaths = currentPaths;
  } else if (mergeBase === head) {
    mergeBasePaths = await listMigrationsAtRef("HEAD^");
  } else {
    mergeBasePaths = await listMigrationsAtRef(mergeBase);
  }

  const violations = findFlywayViolations({
    currentPaths,
    basePaths,
    mergeBasePaths,
  });
  if (violations.length > 0) {
    for (const violation of violations) {
      console.error(`check-flyway-migrations: ${violation}`);
    }
    process.exit(1);
  }
  console.log(
    `check-flyway-migrations: OK (${String(parseAll(currentPaths).length)} migrations checked against ${baseRef})`,
  );
}

if (import.meta.main) {
  await main();
}
