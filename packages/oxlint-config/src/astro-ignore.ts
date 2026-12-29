import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { resolveWorkspaceConfigPath } from "./astro-shadow.js";
import { normalizeRelativePath } from "./suppressions.js";

const ASTRO_IGNORED_DIRS = new Set([
  "node_modules",
  "dist",
  "build",
  ".astro",
  ".cache",
  "generated",
  "architecture-fixtures",
  "storybook-static",
  "playwright-report",
  "test-results",
]);

export type CompiledIgnorePattern = {
  negated: boolean;
  dirOnly: boolean;
  hasSlash: boolean;
  pattern: string;
};

function readObjectField(value: unknown, key: string): unknown {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return undefined;
  }
  return new Map<string, unknown>(Object.entries(value)).get(key);
}

/**
 * Load `ignorePatterns` from the resolved workspace oxlint config, excluding
 * `"**\/*.astro"` (which `recommended()` adds so native oxlint skips `.astro`
 * files while `oxlint-run`'s Astro pass still checks them).
 */
export async function loadWorkspaceIgnorePatterns(
  workspaceConfigPath: string | null,
): Promise<string[]> {
  if (workspaceConfigPath === null) {
    return [];
  }

  let rawConfig: unknown;
  if (workspaceConfigPath.endsWith(".json")) {
    rawConfig = JSON.parse(readFileSync(workspaceConfigPath, "utf8"));
  } else {
    const loaded: unknown = await import(
      pathToFileURL(workspaceConfigPath).href
    );
    rawConfig = readObjectField(loaded, "default");
  }

  const patterns = readObjectField(rawConfig, "ignorePatterns");
  if (!Array.isArray(patterns)) {
    return [];
  }

  return patterns.flatMap((pattern) =>
    typeof pattern === "string" && pattern !== "**/*.astro" ? [pattern] : [],
  );
}

export function compileIgnorePatterns(
  patterns: readonly string[],
): CompiledIgnorePattern[] {
  const compiled: CompiledIgnorePattern[] = [];
  for (const rawPattern of patterns) {
    const trimmed = rawPattern.trim();
    if (trimmed.length === 0 || trimmed.startsWith("#")) {
      continue;
    }
    const negated = trimmed.startsWith("!");
    let pattern = negated ? trimmed.slice(1) : trimmed;
    if (pattern.startsWith("./")) {
      pattern = pattern.slice(2);
    } else if (pattern.startsWith("/")) {
      pattern = pattern.slice(1);
    }
    const dirOnly = pattern.endsWith("/");
    if (dirOnly) {
      pattern = pattern.slice(0, -1);
    }
    if (pattern.length === 0) {
      continue;
    }
    compiled.push({
      negated,
      dirOnly,
      hasSlash: pattern.includes("/"),
      pattern,
    });
  }
  return compiled;
}

function matchesIgnorePattern(
  relPath: string,
  entry: CompiledIgnorePattern,
): boolean {
  const { pattern, dirOnly, hasSlash } = entry;
  if (!hasSlash) {
    if (dirOnly) {
      return (
        path.posix.matchesGlob(relPath, `${pattern}/**`) ||
        path.posix.matchesGlob(relPath, `**/${pattern}/**`)
      );
    }
    return (
      path.posix.matchesGlob(relPath, pattern) ||
      path.posix.matchesGlob(relPath, `**/${pattern}`) ||
      path.posix.matchesGlob(relPath, `${pattern}/**`) ||
      path.posix.matchesGlob(relPath, `**/${pattern}/**`)
    );
  }
  if (dirOnly) {
    return path.posix.matchesGlob(relPath, `${pattern}/**`);
  }
  if (path.posix.matchesGlob(relPath, pattern)) {
    return true;
  }
  if (!pattern.endsWith("/**") && !pattern.endsWith("/**/*")) {
    return path.posix.matchesGlob(relPath, `${pattern}/**`);
  }
  return false;
}

function matchesSubtreeEntry(
  relDir: string,
  entry: CompiledIgnorePattern,
): boolean {
  const { pattern, dirOnly, hasSlash } = entry;
  if (dirOnly) {
    return (
      path.posix.matchesGlob(relDir, pattern) ||
      (!hasSlash && path.posix.matchesGlob(relDir, `**/${pattern}`))
    );
  }
  if (pattern.endsWith("/**/*")) {
    const base = pattern.slice(0, -"/**/*".length);
    return base.length > 0 && path.posix.matchesGlob(relDir, base);
  }
  if (pattern.endsWith("/**")) {
    const base = pattern.slice(0, -"/**".length);
    return base.length > 0 && path.posix.matchesGlob(relDir, base);
  }
  if (!hasSlash && !pattern.includes("*")) {
    return (
      path.posix.matchesGlob(relDir, pattern) ||
      path.posix.matchesGlob(relDir, `**/${pattern}`)
    );
  }
  return false;
}

export function isSubtreeIgnored(
  relDir: string,
  compiled: readonly CompiledIgnorePattern[],
): boolean {
  return compiled.some((entry) => matchesSubtreeEntry(relDir, entry));
}

export function isCompiledPathIgnored(
  relPath: string,
  compiled: readonly CompiledIgnorePattern[],
): boolean {
  let ignored = false;
  for (const entry of compiled) {
    if (matchesIgnorePattern(relPath, entry)) {
      ignored = !entry.negated;
    }
  }
  return ignored;
}

/**
 * Evaluate gitignore/oxlint-style `ignorePatterns` against a cwd-relative POSIX path.
 */
export function isAstroPathIgnored(
  relPath: string,
  ignorePatterns: readonly string[],
): boolean {
  if (ignorePatterns.length === 0) {
    return false;
  }
  return isCompiledPathIgnored(relPath, compileIgnorePatterns(ignorePatterns));
}

/**
 * Find `.astro` files within the given targets, skipping ignored build/cache dirs
 * and any matching `ignorePatterns`.
 */
export function findAstroFilesInTargets(
  cwd: string,
  targets: readonly string[],
  ignorePatterns: readonly string[] = [],
): string[] {
  const results: string[] = [];
  const compiled = compileIgnorePatterns(ignorePatterns);
  const canPruneDirs =
    compiled.length > 0 && compiled.every((entry) => !entry.negated);

  function includeAstroFile(absFile: string): void {
    const relPath = normalizeRelativePath(cwd, absFile);
    if (compiled.length === 0 || !isCompiledPathIgnored(relPath, compiled)) {
      results.push(absFile);
    }
  }

  function walk(dir: string): void {
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (ASTRO_IGNORED_DIRS.has(entry.name)) {
        continue;
      }
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (
          canPruneDirs &&
          isSubtreeIgnored(normalizeRelativePath(cwd, full), compiled)
        ) {
          continue;
        }
        walk(full);
      } else if (entry.isFile() && entry.name.endsWith(".astro")) {
        includeAstroFile(full);
      }
    }
  }

  for (const target of targets) {
    const absTarget = path.resolve(cwd, target);
    const stat = statSync(absTarget, { throwIfNoEntry: false });
    if (stat === undefined) {
      continue;
    }
    if (stat.isDirectory()) {
      walk(absTarget);
    } else if (stat.isFile() && absTarget.endsWith(".astro")) {
      includeAstroFile(absTarget);
    }
  }

  return [...new Set(results)].sort((a, b) => a.localeCompare(b));
}

/**
 * Resolve `.astro` files to lint after applying both CLI `--ignore-pattern`
 * flags and `ignorePatterns` from the workspace oxlint config.
 */
export async function resolveAstroFilesToLint(
  cwd: string,
  targets: readonly string[],
  explicitConfig: string | undefined,
  cliIgnorePatterns: readonly string[],
): Promise<{ astroFiles: string[]; workspaceConfigPath: string | null }> {
  const candidates = findAstroFilesInTargets(cwd, targets, cliIgnorePatterns);
  if (candidates.length === 0) {
    return { astroFiles: [], workspaceConfigPath: null };
  }

  const workspaceConfigPath = resolveWorkspaceConfigPath(cwd, explicitConfig);
  const configIgnorePatterns =
    await loadWorkspaceIgnorePatterns(workspaceConfigPath);
  const combinedIgnorePatterns = [
    ...configIgnorePatterns,
    ...cliIgnorePatterns,
  ];
  if (combinedIgnorePatterns.length === 0) {
    return { astroFiles: candidates, workspaceConfigPath };
  }

  const compiled = compileIgnorePatterns(combinedIgnorePatterns);
  const astroFiles = candidates.filter(
    (absAstro) =>
      !isCompiledPathIgnored(normalizeRelativePath(cwd, absAstro), compiled),
  );
  return { astroFiles, workspaceConfigPath };
}
