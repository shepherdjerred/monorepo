import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import type tsTypes from "typescript";
import type { LintDiagnostic } from "./suppressions.js";
import { isFileWithinTargets, normalizeRelativePath } from "./suppressions.js";

const RULE_NAME = "custom-rules/no-redundant-zod-parse";

const DEFAULT_IGNORED_SEGMENTS = new Set([
  "node_modules",
  "dist",
  "build",
  ".astro",
  ".cache",
  "generated",
  "architecture-fixtures",
]);

function isIgnoredPath(relPath: string): boolean {
  const segments = relPath.split("/");
  return segments.some((seg) => DEFAULT_IGNORED_SEGMENTS.has(seg));
}

function collectCandidateFiles(
  cwd: string,
  targets: readonly string[],
): string[] {
  const candidates: string[] = [];

  function walk(dir: string): void {
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (DEFAULT_IGNORED_SEGMENTS.has(entry.name)) {
        continue;
      }
      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(fullPath);
      } else if (
        entry.isFile() &&
        (entry.name.endsWith(".ts") || entry.name.endsWith(".tsx")) &&
        !entry.name.endsWith(".d.ts")
      ) {
        const relPath = normalizeRelativePath(cwd, fullPath);
        if (
          !relPath.startsWith("..") &&
          !isIgnoredPath(relPath) &&
          (targets.length === 0 || isFileWithinTargets(relPath, cwd, targets))
        ) {
          try {
            const content = readFileSync(fullPath, "utf8");
            if (content.includes(".parse(")) {
              candidates.push(fullPath);
            }
          } catch {
            // Skip unreadable files
          }
        }
      }
    }
  }

  for (const target of targets) {
    const absTarget = path.resolve(cwd, target);
    if (!existsSync(absTarget)) {
      continue;
    }
    try {
      const stat = statSync(absTarget);
      if (stat.isDirectory()) {
        walk(absTarget);
      } else if (
        stat.isFile() &&
        (absTarget.endsWith(".ts") || absTarget.endsWith(".tsx")) &&
        !absTarget.endsWith(".d.ts")
      ) {
        const content = readFileSync(absTarget, "utf8");
        if (content.includes(".parse(")) {
          candidates.push(absTarget);
        }
      }
    } catch {
      continue;
    }
  }

  return [...new Set(candidates)];
}

function isZodSchemaType(
  checker: tsTypes.TypeChecker,
  node: tsTypes.Node,
): boolean {
  try {
    const type = checker.getTypeAtLocation(node);
    const typeString = checker.typeToString(type);
    return typeString.includes("Zod");
  } catch {
    return false;
  }
}

function isUnknownOrAny(typeString: string): boolean {
  return typeString === "unknown" || typeString === "any";
}

function isInSafeParseConditional(
  ts: typeof tsTypes,
  parseCallNode: tsTypes.CallExpression,
  schemaNode: tsTypes.Expression,
  argument: tsTypes.Expression,
  sourceFile: tsTypes.SourceFile,
): boolean {
  let parent: tsTypes.Node | undefined = parseCallNode.parent;
  while (parent !== undefined) {
    if (ts.isConditionalExpression(parent)) {
      const cond = parent.condition;
      if (
        ts.isPropertyAccessExpression(cond) &&
        cond.name.text === "success" &&
        ts.isCallExpression(cond.expression) &&
        ts.isPropertyAccessExpression(cond.expression.expression) &&
        cond.expression.expression.name.text === "safeParse"
      ) {
        const safeParseSchema = cond.expression.expression.expression;
        const safeParseArg = cond.expression.arguments[0];
        const isSameSchema =
          safeParseSchema.getText(sourceFile) ===
          schemaNode.getText(sourceFile);
        const isSameArg =
          safeParseArg !== undefined &&
          safeParseArg.getText(sourceFile) === argument.getText(sourceFile);
        return isSameSchema && isSameArg;
      }
    }
    parent = parent.parent;
  }
  return false;
}

function hasInlineDisableComment(
  lines: readonly string[],
  zeroBasedLine: number,
): boolean {
  const candidateLines: string[] = [];
  if (zeroBasedLine > 0) {
    const prev = lines[zeroBasedLine - 1];
    if (prev !== undefined) {
      candidateLines.push(prev);
    }
  }
  const current = lines[zeroBasedLine];
  if (current !== undefined) {
    candidateLines.push(current);
  }

  for (const text of candidateLines) {
    if (
      /(?:oxlint|eslint)-disable(?:-next-line|-line)?\b/.test(text) &&
      text.includes(RULE_NAME)
    ) {
      return true;
    }
  }
  return false;
}

export type CheckZodTypesOptions = {
  cwd: string;
  targets?: readonly string[];
  tsconfigPath?: string;
};

/**
 * Standalone TypeScript type-checker pass for `custom-rules/no-redundant-zod-parse`.
 *
 * Pre-scans `.ts`/`.tsx` files with pure `node:fs` before lazily importing
 * `typescript`, so packages without `.parse(` calls pay ~1ms and never load
 * the TypeScript compiler. When candidates exist, `ts.createProgram` is scoped
 * to those candidate files + their imports rather than the entire workspace.
 */
export async function checkZodTypes(
  options: CheckZodTypesOptions,
): Promise<LintDiagnostic[]> {
  const { cwd, targets = ["."] } = options;
  const tsconfigPath = options.tsconfigPath ?? path.join(cwd, "tsconfig.json");

  if (!existsSync(tsconfigPath)) {
    return [];
  }

  const candidateFiles = collectCandidateFiles(cwd, targets);
  if (candidateFiles.length === 0) {
    return [];
  }

  const tsModule = await import("typescript");
  const ts = tsModule.default;

  const configFile = ts.readConfigFile(tsconfigPath, (filePath) =>
    ts.sys.readFile(filePath),
  );
  if (configFile.error) {
    return [];
  }

  const parsed = ts.parseJsonConfigFileContent(
    configFile.config,
    ts.sys,
    path.dirname(tsconfigPath),
  );
  const includedSet = new Set(parsed.fileNames.map((f) => path.resolve(f)));
  const projectCandidates = candidateFiles.filter((f) => includedSet.has(f));
  if (projectCandidates.length === 0) {
    return [];
  }

  const program = ts.createProgram({
    rootNames: projectCandidates,
    options: {
      ...parsed.options,
      noEmit: true,
      skipLibCheck: true,
    },
  });
  const checker = program.getTypeChecker();
  const diagnostics: LintDiagnostic[] = [];

  for (const absFile of projectCandidates) {
    const sourceFile = program.getSourceFile(absFile);
    if (!sourceFile) {
      continue;
    }
    const relPath = normalizeRelativePath(cwd, absFile);
    const lines = sourceFile.text.split("\n");

    const visit = (node: tsTypes.Node): void => {
      if (
        ts.isCallExpression(node) &&
        ts.isPropertyAccessExpression(node.expression) &&
        node.expression.name.text === "parse" &&
        node.arguments.length > 0
      ) {
        const schemaNode = node.expression.expression;
        const argument = node.arguments[0];
        if (argument !== undefined && isZodSchemaType(checker, schemaNode)) {
          try {
            const argType = checker.getTypeAtLocation(argument);
            const argTypeString = checker.typeToString(argType);
            if (!isUnknownOrAny(argTypeString)) {
              const parseReturnType = checker.getTypeAtLocation(node);
              const parseReturnTypeString =
                checker.typeToString(parseReturnType);

              if (
                argTypeString === parseReturnTypeString &&
                !isInSafeParseConditional(
                  ts,
                  node,
                  schemaNode,
                  argument,
                  sourceFile,
                )
              ) {
                const pos = sourceFile.getLineAndCharacterOfPosition(
                  node.expression.name.getStart(sourceFile),
                );
                if (!hasInlineDisableComment(lines, pos.line)) {
                  const valueName = ts.isIdentifier(argument)
                    ? argument.text
                    : argument.getText(sourceFile);
                  diagnostics.push({
                    filename: relPath,
                    line: pos.line + 1,
                    column: pos.character + 1,
                    severity: "error",
                    code: RULE_NAME,
                    message: `Redundant Zod parse: the value '${valueName}' already has type '${argTypeString}' which matches the schema output. Zod validation is for unknown/untrusted data.`,
                  });
                }
              }
            }
          } catch {
            // Skip unanalyzable nodes
          }
        }
      }
      ts.forEachChild(node, visit);
    };

    visit(sourceFile);
  }

  return diagnostics;
}
