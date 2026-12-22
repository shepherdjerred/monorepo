#!/usr/bin/env bun
/**
 * Static guard enforcing bounded pagination in `packages/**\/migration/**\/*.ts`.
 *
 * Unbounded `.all()` reads on SQLite or `.findMany()` calls without `take` in
 * migration scripts can load gigabytes of legacy data into memory and OOM
 * init containers. Every such query must either paginate (`LIMIT` / `take`) or
 * carry an explicit `// bounded-small-table: <reason>` annotation on the line
 * immediately above it for genuinely small configuration/lookup tables.
 */
import path from "node:path";
import { run } from "../../lib/run.ts";
import {
  analyzeMigrationSource,
  type PaginationViolation,
} from "./analyze-migration-pagination.ts";

const MIGRATION_SEGMENT = "/migration/";

export function isMigrationSourcePath(filePath: string): boolean {
  const normalized = filePath.replaceAll("\\", "/");
  if (!normalized.startsWith("packages/")) return false;
  if (!normalized.includes(MIGRATION_SEGMENT)) return false;
  if (!normalized.endsWith(".ts")) return false;
  if (
    normalized.endsWith(".test.ts") ||
    normalized.endsWith(".spec.ts") ||
    normalized.endsWith(".d.ts")
  ) {
    return false;
  }
  const segments = normalized.split("/");
  return !segments.includes("generated") && !segments.includes("node_modules");
}

export function selectMigrationFiles(paths: readonly string[]): string[] {
  return paths.filter((entry) => isMigrationSourcePath(entry)).toSorted();
}

async function trackedMigrationFiles(root: string): Promise<string[]> {
  const listed = await run(["git", "ls-files", "-z", "--", "packages"], {
    cwd: root,
    capture: true,
    echoCapturedStdout: false,
  });
  return selectMigrationFiles(
    listed.stdout.split("\0").filter((entry) => entry !== ""),
  );
}

export async function checkMigrationPagination(
  root: string,
  explicitFiles?: readonly string[],
): Promise<PaginationViolation[]> {
  const files =
    explicitFiles !== undefined && explicitFiles.length > 0
      ? selectMigrationFiles(explicitFiles)
      : await trackedMigrationFiles(root);
  const violations: PaginationViolation[] = [];
  for (const relPath of files) {
    const absPath = path.resolve(root, relPath);
    const file = Bun.file(absPath);
    if (!(await file.exists())) continue;
    violations.push(...analyzeMigrationSource(relPath, await file.text()));
  }
  return violations.toSorted(
    (left, right) =>
      left.file.localeCompare(right.file) || left.line - right.line,
  );
}

export async function runMigrationPaginationCheck(options: {
  readonly root: string;
  readonly explicitFiles?: readonly string[];
  readonly log?: (line: string) => void;
  readonly error?: (line: string) => void;
}): Promise<number> {
  const { root, explicitFiles } = options;
  const log =
    options.log ??
    ((line: string) => {
      console.log(line);
    });
  const error =
    options.error ??
    ((line: string) => {
      console.error(line);
    });
  const files =
    explicitFiles !== undefined && explicitFiles.length > 0
      ? selectMigrationFiles(explicitFiles)
      : await trackedMigrationFiles(root);
  const violations = await checkMigrationPagination(root, files);
  for (const violation of violations) {
    error(
      `FAIL ${violation.file}:${String(violation.line)} [${violation.rule}]: ${violation.message}`,
    );
  }
  if (violations.length > 0) {
    error(
      `\ncheck-migration-pagination: FAIL (${String(violations.length)} violation(s) across ${String(files.length)} migration file(s)).`,
    );
    return 1;
  }
  log(
    `check-migration-pagination: OK (${String(files.length)} migration file(s) verified)`,
  );
  return 0;
}

if (import.meta.main) {
  const root = path.resolve(import.meta.dir, "../../..");
  const explicit = Bun.argv.slice(2);
  process.exitCode = await runMigrationPaginationCheck({
    root,
    explicitFiles: explicit,
  });
}
