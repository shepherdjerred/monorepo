import { Glob } from "bun";
import { createHash } from "node:crypto";
import path from "node:path";
import {
  evaluateAllowlist,
  type AllowlistEntry,
  type GateId,
} from "./rules.ts";

export type GateReport = {
  readonly id: GateId;
  readonly ok: boolean;
  readonly violations: readonly string[];
  readonly staleAllowlist: readonly string[];
  readonly allowlistedCount: number;
  readonly summary: string;
};

export function hash1p(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

/** The allowlists and the ignored directories are written with `/`. */
export function repoPath(relPath: string): string {
  return relPath.replaceAll("\\", "/");
}

function isIgnoredScanPath(relPath: string): boolean {
  return (
    relPath.includes("/node_modules/") ||
    relPath.includes("/dist/") ||
    relPath.includes("/generated/") ||
    relPath.includes("/target/") ||
    relPath.includes("/.venv/") ||
    relPath.includes(".test.") ||
    relPath.includes(".spec.") ||
    relPath.startsWith("packages/dotfiles/dot_agents/skills/")
  );
}

export async function scanFiles(
  root: string,
  pattern: string,
  filter?: (relPath: string) => boolean,
): Promise<string[]> {
  const results: string[] = [];
  for await (const found of new Glob(pattern).scan({ cwd: root })) {
    const relPath = repoPath(found);
    if (isIgnoredScanPath(relPath)) continue;
    if (filter !== undefined && !filter(relPath)) continue;
    results.push(relPath);
  }
  return results.toSorted();
}

export async function resolveCdk8sPaths(
  root: string,
  cdk8sSource: string | readonly string[],
): Promise<string[]> {
  const sources = typeof cdk8sSource === "string" ? [cdk8sSource] : cdk8sSource;
  const results: string[] = [];
  for (const source of sources) {
    const cdk8sTarget = path.join(
      root,
      "packages/homelab/src/cdk8s/src",
      source,
    );
    if (source.endsWith(".ts")) {
      results.push(repoPath(path.relative(root, cdk8sTarget)));
    } else {
      results.push(
        ...(await scanFiles(
          root,
          `packages/homelab/src/cdk8s/src/${source}/**/*.ts`,
        )),
      );
    }
  }
  return results;
}

export async function anyFileMatches(
  root: string,
  relPaths: readonly string[],
  predicate: (text: string) => boolean,
): Promise<boolean> {
  for (const relPath of relPaths) {
    const file = Bun.file(path.join(root, relPath));
    if (!(await file.exists())) continue;
    if (predicate(await file.text())) return true;
  }
  return false;
}

export function recordAllowlistResult(input: {
  readonly label: string;
  readonly observed: readonly string[];
  readonly allowlist: readonly AllowlistEntry[];
  readonly violations: string[];
  readonly staleAllowlist: string[];
}): number {
  const result = evaluateAllowlist(input.observed, input.allowlist);
  for (const invalid of result.invalidEntries) input.violations.push(invalid);
  for (const item of result.unexpected)
    input.violations.push(`${input.label}: unexpected violation ${item}`);
  for (const entry of result.stale)
    input.staleAllowlist.push(
      `${input.label}: stale allowlist entry ${entry.id}`,
    );
  return result.allowlisted.length;
}
