import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import type tsTypes from "typescript";
import {
  type LintDiagnostic,
  isFileWithinTargets,
  normalizeRelativePath,
} from "./suppressions.js";

const REDUNDANT_PARSE_RULE = "custom-rules/no-redundant-zod-parse";
const SCHEMA_NAMING_RULE = "custom-rules/zod-schema-naming";

const CANDIDATE_SCHEMA_DECL_PATTERN = /\bconst\s+\w*Schema\b/;
const PASCAL_CASE_PATTERN = /^_?[A-Z][a-zA-Z0-9]*$/;
const CAMEL_CASE_PATTERN = /^_?[a-z][a-zA-Z0-9]*$/;

function needsZodTypeCheck(content: string): boolean {
  return (
    content.includes(".parse(") || CANDIDATE_SCHEMA_DECL_PATTERN.test(content)
  );
}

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
            if (needsZodTypeCheck(content)) {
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
        if (needsZodTypeCheck(content)) {
          candidates.push(absTarget);
        }
      }
    } catch {
      continue;
    }
  }

  return [...new Set(candidates)];
}

const RUNTIME_CONSTRAINT_TYPE_MARKERS = [
  "$strict",
  "ZodISODateTime",
  "ZodISODate",
  "ZodISOTime",
  "ZodISODuration",
  "ZodUUID",
  "ZodEmail",
  "ZodURL",
  "ZodIPv4",
  "ZodIPv6",
  "ZodCIDRv4",
  "ZodCIDRv6",
  "ZodBase64",
  "ZodJWT",
  "ZodE164",
  "ZodCUID",
  "ZodCUID2",
  "ZodULID",
  "ZodNanoID",
  "ZodPipe",
  "ZodTransform",
];

const RUNTIME_CONSTRAINT_CALL_PATTERN =
  /\.(?:refine|superRefine|check|min|max|length|regex|nonempty|int|positive|nonnegative|negative|nonpositive|finite|multipleOf|startsWith|endsWith|includes|trim|toLowerCase|toUpperCase|strict|strictObject|transform|pipe|email|url|uuid|datetime|date|time|duration|ip|cidr|base64|jwt|e164|cuid|cuid2|ulid|nanoid)\s*\(/;

function hasRuntimeConstraints(
  ts: typeof tsTypes,
  checker: tsTypes.TypeChecker,
  schemaNode: tsTypes.Expression,
  schemaTypeString: string,
  sourceFile: tsTypes.SourceFile,
): boolean {
  if (
    RUNTIME_CONSTRAINT_TYPE_MARKERS.some((marker) =>
      schemaTypeString.includes(marker),
    )
  ) {
    return true;
  }

  if (RUNTIME_CONSTRAINT_CALL_PATTERN.test(schemaNode.getText(sourceFile))) {
    return true;
  }

  // Follow symbol (and import alias) to the schema's declaration initializer.
  try {
    let symbol = checker.getSymbolAtLocation(schemaNode);
    if (symbol && (symbol.flags & ts.SymbolFlags.Alias) !== 0) {
      symbol = checker.getAliasedSymbol(symbol);
    }
    const decl = symbol?.valueDeclaration;
    if (decl && ts.isVariableDeclaration(decl) && decl.initializer) {
      const declText = decl.initializer.getText(decl.getSourceFile());
      if (RUNTIME_CONSTRAINT_CALL_PATTERN.test(declText)) {
        return true;
      }
    }
  } catch {
    // Fall back to type-only check if symbol cannot be resolved
  }

  return false;
}

function getZodSchemaTypeString(
  checker: tsTypes.TypeChecker,
  node: tsTypes.Node,
): string | null {
  try {
    const type = checker.getTypeAtLocation(node);
    const typeString = checker.typeToString(type);
    return typeString.includes("Zod") ? typeString : null;
  } catch {
    return null;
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
  ruleName: string,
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
      text.includes(ruleName)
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
  /** Optional explicit candidate file paths (skips directory walk when provided). */
  explicitFiles?: readonly string[];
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

  const candidateFiles =
    options.explicitFiles === undefined
      ? collectCandidateFiles(cwd, targets)
      : options.explicitFiles.filter((absFile) => {
          try {
            return needsZodTypeCheck(readFileSync(absFile, "utf8"));
          } catch {
            return false;
          }
        });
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
        const schemaTypeString =
          argument === undefined
            ? null
            : getZodSchemaTypeString(checker, schemaNode);
        if (
          argument !== undefined &&
          schemaTypeString !== null &&
          !hasRuntimeConstraints(
            ts,
            checker,
            schemaNode,
            schemaTypeString,
            sourceFile,
          )
        ) {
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
                if (
                  !hasInlineDisableComment(
                    lines,
                    pos.line,
                    REDUNDANT_PARSE_RULE,
                  )
                ) {
                  const valueName = ts.isIdentifier(argument)
                    ? argument.text
                    : argument.getText(sourceFile);
                  diagnostics.push({
                    filename: relPath,
                    line: pos.line + 1,
                    column: pos.character + 1,
                    severity: "error",
                    code: REDUNDANT_PARSE_RULE,
                    message: `Redundant Zod parse: the value '${valueName}' already has type '${argTypeString}' which matches the schema output. Zod validation is for unknown/untrusted data.`,
                  });
                }
              }
            }
          } catch {
            // Skip unanalyzable nodes
          }
        }
      } else if (
        ts.isVariableDeclaration(node) &&
        ts.isIdentifier(node.name) &&
        node.initializer !== undefined &&
        ts.isVariableDeclarationList(node.parent) &&
        (node.parent.flags & ts.NodeFlags.Const) !== 0 &&
        node.name.text.endsWith("Schema")
      ) {
        const varName = node.name.text;
        const isZod =
          getZodSchemaTypeString(checker, node.initializer) !== null;
        let namingMessage: string | null = null;
        if (isZod && !PASCAL_CASE_PATTERN.test(varName)) {
          namingMessage = `Zod schema variables should use PascalCase naming convention. Found '${varName}', expected PascalCase.`;
        } else if (!isZod && !CAMEL_CASE_PATTERN.test(varName)) {
          namingMessage = `Non-Zod variables ending with 'Schema' should use camelCase naming convention. Found '${varName}', expected camelCase.`;
        }
        if (namingMessage !== null) {
          const pos = sourceFile.getLineAndCharacterOfPosition(
            node.name.getStart(sourceFile),
          );
          if (!hasInlineDisableComment(lines, pos.line, SCHEMA_NAMING_RULE)) {
            diagnostics.push({
              filename: relPath,
              line: pos.line + 1,
              column: pos.character + 1,
              severity: "error",
              code: SCHEMA_NAMING_RULE,
              message: namingMessage,
            });
          }
        }
      }
      ts.forEachChild(node, visit);
    };

    visit(sourceFile);
  }

  return diagnostics;
}
