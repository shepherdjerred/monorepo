import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { z } from "zod";

export const SuppressionEntrySchema = z.object({
  count: z.number().int().positive(),
});

export const SuppressionsFileSchema = z.record(
  z.string(),
  z.record(z.string(), SuppressionEntrySchema),
);

export type SuppressionsMap = z.infer<typeof SuppressionsFileSchema>;

export type LintDiagnostic = {
  filename: string;
  line: number;
  column: number;
  severity: "error" | "warning";
  code: string | null;
  message: string;
  help?: string;
};

export type StaleSuppression = {
  filename: string;
  rule: string;
  expectedCount: number;
  actualCount: number;
};

export type SuppressionResult = {
  activeDiagnostics: LintDiagnostic[];
  suppressedErrorCount: number;
  staleSuppressions: StaleSuppression[];
};

const CODE_PATTERN = /^([^(]+)\(([^)]+)\)$/;

/**
 * Normalize Oxlint JSON diagnostic codes (`plugin(rule)`) to canonical `plugin/rule`
 * (or bare `rule` for core `eslint(...)` rules).
 */
export function normalizeRuleCode(
  code: string | null | undefined,
): string | null {
  if (code == null || code.trim().length === 0) {
    return null;
  }
  const match = CODE_PATTERN.exec(code.trim());
  if (!match) {
    return code.trim();
  }
  const plugin = match[1];
  const rule = match[2];
  if (
    plugin === undefined ||
    rule === undefined ||
    plugin.length === 0 ||
    rule.length === 0
  ) {
    return code.trim();
  }
  if (plugin === "eslint") {
    return rule;
  }
  return `${plugin}/${rule}`;
}

export function normalizeRelativePath(cwd: string, filePath: string): string {
  const abs = path.isAbsolute(filePath)
    ? filePath
    : path.resolve(cwd, filePath);
  return path.relative(cwd, abs).split(path.sep).join("/");
}

export function loadSuppressions(filePath: string): SuppressionsMap {
  if (!existsSync(filePath)) {
    return {};
  }
  const raw = readFileSync(filePath, "utf8");
  const parsed: unknown = JSON.parse(raw);
  return SuppressionsFileSchema.parse(parsed);
}

function orderRulesForFile(
  rules: Record<string, { count: number }>,
): Record<string, { count: number }> {
  const orderedRules: Record<string, { count: number }> = {};
  const sortedRules = Object.keys(rules).sort((a, b) => a.localeCompare(b));
  for (const rule of sortedRules) {
    const entry = rules[rule];
    if (entry && entry.count > 0) {
      orderedRules[rule] = { count: entry.count };
    }
  }
  return orderedRules;
}

export function writeSuppressions(
  filePath: string,
  suppressions: SuppressionsMap,
): void {
  const sortedFiles = Object.keys(suppressions).sort((a, b) =>
    a.localeCompare(b),
  );
  const ordered: SuppressionsMap = {};

  for (const file of sortedFiles) {
    const rules = suppressions[file];
    if (!rules) {
      continue;
    }
    const orderedRules = orderRulesForFile(rules);
    if (Object.keys(orderedRules).length > 0) {
      ordered[file] = orderedRules;
    }
  }

  if (Object.keys(ordered).length === 0) {
    if (existsSync(filePath)) {
      rmSync(filePath);
    }
    return;
  }

  writeFileSync(filePath, `${JSON.stringify(ordered, null, 2)}\n`, "utf8");
}

export function isFileWithinTargets(
  relFile: string,
  cwd: string,
  targets: readonly string[],
): boolean {
  const absFile = path.resolve(cwd, relFile);
  for (const target of targets) {
    const absTarget = path.resolve(cwd, target);
    if (absTarget === cwd || absFile === absTarget) {
      return true;
    }
    const rel = path.relative(absTarget, absFile);
    if (rel !== "" && !rel.startsWith("..") && !path.isAbsolute(rel)) {
      return true;
    }
  }
  return false;
}

/**
 * Count error diagnostics per `(relativeFile, canonicalRule)`.
 */
export function countErrorDiagnostics(
  diagnostics: readonly LintDiagnostic[],
): Map<string, Map<string, number>> {
  const counts = new Map<string, Map<string, number>>();
  for (const diag of diagnostics) {
    if (diag.severity !== "error" || diag.code === null) {
      continue;
    }
    let fileCounts = counts.get(diag.filename);
    if (!fileCounts) {
      fileCounts = new Map<string, number>();
      counts.set(diag.filename, fileCounts);
    }
    fileCounts.set(diag.code, (fileCounts.get(diag.code) ?? 0) + 1);
  }
  return counts;
}

/**
 * Apply suppressions to diagnostics, detecting both unsuppressed violations
 * (`actual > expected`) and stale suppressions (`actual < expected`).
 */
export function applySuppressions(
  diagnostics: readonly LintDiagnostic[],
  suppressions: SuppressionsMap,
  cwd: string,
  targets: readonly string[],
): SuppressionResult {
  const errorCounts = countErrorDiagnostics(diagnostics);
  const suppressedBuckets = new Set<string>();
  const staleSuppressions: StaleSuppression[] = [];
  let suppressedErrorCount = 0;

  for (const [file, rules] of Object.entries(suppressions)) {
    if (!isFileWithinTargets(file, cwd, targets)) {
      continue;
    }
    const actualFileCounts = errorCounts.get(file);
    for (const [rule, entry] of Object.entries(rules)) {
      const actual = actualFileCounts?.get(rule) ?? 0;
      if (actual === entry.count) {
        suppressedBuckets.add(`${file}\0${rule}`);
        suppressedErrorCount += actual;
      } else if (actual < entry.count) {
        if (actual > 0) {
          suppressedBuckets.add(`${file}\0${rule}`);
          suppressedErrorCount += actual;
        }
        staleSuppressions.push({
          filename: file,
          rule,
          expectedCount: entry.count,
          actualCount: actual,
        });
      }
      // If actual > entry.count, do NOT suppress the bucket so every violation surfaces.
    }
  }

  const activeDiagnostics = diagnostics.filter((diag) => {
    if (diag.severity !== "error" || diag.code === null) {
      return true;
    }
    return !suppressedBuckets.has(`${diag.filename}\0${diag.code}`);
  });

  return {
    activeDiagnostics,
    suppressedErrorCount,
    staleSuppressions,
  };
}

/**
 * Build a fresh suppressions map from all current error diagnostics (`--suppress-all`).
 */
export function buildSuppressionsFromDiagnostics(
  diagnostics: readonly LintDiagnostic[],
  existing: SuppressionsMap,
  cwd: string,
  targets: readonly string[],
): SuppressionsMap {
  const next: SuppressionsMap = {};

  // Preserve entries for files outside the targeted subset.
  for (const [file, rules] of Object.entries(existing)) {
    if (!isFileWithinTargets(file, cwd, targets)) {
      next[file] = { ...rules };
    }
  }

  const errorCounts = countErrorDiagnostics(diagnostics);
  for (const [file, fileCounts] of errorCounts) {
    const rulesObj: Record<string, { count: number }> = {};
    for (const [rule, count] of fileCounts) {
      if (count > 0) {
        rulesObj[rule] = { count };
      }
    }
    if (Object.keys(rulesObj).length > 0) {
      next[file] = rulesObj;
    }
  }

  return next;
}

/**
 * Prune stale or over-counted suppressions (`--prune-suppressions`).
 */
export function pruneSuppressions(
  diagnostics: readonly LintDiagnostic[],
  existing: SuppressionsMap,
  cwd: string,
  targets: readonly string[],
): SuppressionsMap {
  const errorCounts = countErrorDiagnostics(diagnostics);
  const next: SuppressionsMap = {};

  for (const [file, rules] of Object.entries(existing)) {
    if (!isFileWithinTargets(file, cwd, targets)) {
      next[file] = { ...rules };
      continue;
    }
    const actualFileCounts = errorCounts.get(file);
    const kept: Record<string, { count: number }> = {};
    for (const [rule, entry] of Object.entries(rules)) {
      const actual = actualFileCounts?.get(rule) ?? 0;
      const prunedCount = Math.min(actual, entry.count);
      if (prunedCount > 0) {
        kept[rule] = { count: prunedCount };
      }
    }
    if (Object.keys(kept).length > 0) {
      next[file] = kept;
    }
  }

  return next;
}
