import path from "node:path";

export type LintDiagnostic = {
  filename: string;
  line: number;
  column: number;
  severity: "error" | "warning";
  code: string | null;
  message: string;
  help?: string;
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
