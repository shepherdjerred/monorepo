/**
 * TypeScript AST analyzer for bounded pagination in migration files.
 *
 * Flags unbounded SQLite `.all()` reads (missing `LIMIT`) and Prisma
 * `.findMany()` calls (missing `take`) unless preceded by an explicit
 * `// bounded-small-table: <reason>` justification comment.
 */
import ts from "typescript";

export type PaginationViolationRule =
  | "sqlite-unbounded-all"
  | "prisma-unbounded-find-many";

export type PaginationViolation = {
  readonly file: string;
  readonly line: number;
  readonly rule: PaginationViolationRule;
  readonly message: string;
};

const BOUNDED_ANNOTATION_RE = /^\/\/\s*bounded-small-table:\s*\S+/u;
const LIMIT_KEYWORD_RE = /\bLIMIT\b/iu;

type ScopeFrame = {
  readonly statements: Map<string, ts.Expression | null>;
  readonly strings: Map<string, ts.Expression>;
};

function unwrapExpression(expr: ts.Expression): ts.Expression {
  let current = expr;
  for (;;) {
    if (
      ts.isParenthesizedExpression(current) ||
      ts.isAsExpression(current) ||
      ts.isNonNullExpression(current) ||
      ts.isSatisfiesExpression(current)
    ) {
      current = current.expression;
    } else {
      return current;
    }
  }
}

function sqliteQueryArgument(expr: ts.Expression): {
  readonly isQuery: true;
  readonly sqlArg: ts.Expression | undefined;
} | null {
  const unwrapped = unwrapExpression(expr);
  if (!ts.isCallExpression(unwrapped)) return null;
  if (!ts.isPropertyAccessExpression(unwrapped.expression)) return null;
  const method = unwrapped.expression.name.text;
  if (method !== "query" && method !== "prepare") return null;
  return { isQuery: true, sqlArg: unwrapped.arguments[0] };
}

function lookupStringVar(
  name: string,
  scopes: readonly ScopeFrame[],
): ts.Expression | undefined {
  for (let i = scopes.length - 1; i >= 0; i -= 1) {
    const found = scopes[i]?.strings.get(name);
    if (found !== undefined) return found;
  }
  return undefined;
}

function lookupStatementVar(
  name: string,
  scopes: readonly ScopeFrame[],
): { readonly found: true; readonly sqlArg: ts.Expression | null } | null {
  for (let i = scopes.length - 1; i >= 0; i -= 1) {
    const frame = scopes[i];
    if (frame?.statements.has(name) === true) {
      return { found: true, sqlArg: frame.statements.get(name) ?? null };
    }
  }
  return null;
}

function extractSqlFragments(
  expr: ts.Expression,
  scopes: readonly ScopeFrame[],
  seenVars: ReadonlySet<string> = new Set(),
): string | null {
  const unwrapped = unwrapExpression(expr);
  if (
    ts.isStringLiteral(unwrapped) ||
    ts.isNoSubstitutionTemplateLiteral(unwrapped)
  ) {
    return unwrapped.text;
  }
  if (ts.isTemplateExpression(unwrapped)) {
    return [
      unwrapped.head.text,
      ...unwrapped.templateSpans.map((span) => span.literal.text),
    ].join(" ");
  }
  if (
    ts.isBinaryExpression(unwrapped) &&
    unwrapped.operatorToken.kind === ts.SyntaxKind.PlusToken
  ) {
    const left = extractSqlFragments(unwrapped.left, scopes, seenVars) ?? "";
    const right = extractSqlFragments(unwrapped.right, scopes, seenVars) ?? "";
    return `${left} ${right}`;
  }
  if (ts.isIdentifier(unwrapped) && !seenVars.has(unwrapped.text)) {
    const resolved = lookupStringVar(unwrapped.text, scopes);
    if (resolved !== undefined) {
      return extractSqlFragments(
        resolved,
        scopes,
        new Set([...seenVars, unwrapped.text]),
      );
    }
  }
  return null;
}

function sqlContainsLimit(
  expr: ts.Expression | undefined,
  scopes: readonly ScopeFrame[],
): boolean {
  if (expr === undefined) return false;
  const unwrapped = unwrapExpression(expr);
  if (ts.isConditionalExpression(unwrapped)) {
    return (
      sqlContainsLimit(unwrapped.whenTrue, scopes) &&
      sqlContainsLimit(unwrapped.whenFalse, scopes)
    );
  }
  const fragments = extractSqlFragments(unwrapped, scopes);
  return fragments !== null && LIMIT_KEYWORD_RE.test(fragments);
}

function hasTakeProperty(arg: ts.Expression | undefined): boolean {
  if (arg === undefined) return false;
  const unwrapped = unwrapExpression(arg);
  if (!ts.isObjectLiteralExpression(unwrapped)) return false;
  for (const prop of unwrapped.properties) {
    if (
      ts.isPropertyAssignment(prop) &&
      ((ts.isIdentifier(prop.name) && prop.name.text === "take") ||
        (ts.isStringLiteral(prop.name) && prop.name.text === "take"))
    ) {
      return true;
    }
    if (ts.isShorthandPropertyAssignment(prop) && prop.name.text === "take") {
      return true;
    }
  }
  return false;
}

function hasAnnotationAboveLine(
  lines: readonly string[],
  zeroBasedLine: number,
): boolean {
  for (let idx = zeroBasedLine - 1; idx >= 0; idx -= 1) {
    const trimmed = lines[idx]?.trim() ?? "";
    if (BOUNDED_ANNOTATION_RE.test(trimmed)) return true;
    if (!trimmed.startsWith("//")) return false;
  }
  return false;
}

function enclosingStatement(node: ts.Node): ts.Statement | undefined {
  let current: ts.Node = node;
  while (!ts.isSourceFile(current)) {
    current = current.parent;
    if (ts.isStatement(current)) return current;
  }
  return undefined;
}

function hasBoundedComment(
  sourceFile: ts.SourceFile,
  lines: readonly string[],
  call: ts.CallExpression,
  methodNode: ts.Node,
): boolean {
  const positions = [
    methodNode.getStart(sourceFile),
    call.getStart(sourceFile),
  ];
  const statement = enclosingStatement(call);
  if (statement !== undefined) {
    positions.push(statement.getStart(sourceFile));
  }
  const checkedLines = new Set<number>();
  for (const pos of positions) {
    const lineIndex = sourceFile.getLineAndCharacterOfPosition(pos).line;
    if (checkedLines.has(lineIndex)) continue;
    checkedLines.add(lineIndex);
    if (hasAnnotationAboveLine(lines, lineIndex)) return true;
  }
  return false;
}

function isStringLikeExpression(expr: ts.Expression): boolean {
  const unwrapped = unwrapExpression(expr);
  return (
    ts.isStringLiteral(unwrapped) ||
    ts.isNoSubstitutionTemplateLiteral(unwrapped) ||
    ts.isTemplateExpression(unwrapped) ||
    ts.isBinaryExpression(unwrapped)
  );
}

function recordDeclaration(
  decl: ts.VariableDeclaration,
  scopes: readonly ScopeFrame[],
): void {
  const frame = scopes.at(-1);
  if (
    frame === undefined ||
    !ts.isIdentifier(decl.name) ||
    decl.initializer === undefined
  ) {
    return;
  }
  const query = sqliteQueryArgument(decl.initializer);
  if (query !== null) {
    frame.statements.set(decl.name.text, query.sqlArg ?? null);
    return;
  }
  if (isStringLikeExpression(decl.initializer)) {
    frame.strings.set(decl.name.text, decl.initializer);
  }
}

type CallCheckContext = {
  readonly filePath: string;
  readonly sourceFile: ts.SourceFile;
  readonly lines: readonly string[];
  readonly scopes: readonly ScopeFrame[];
  readonly call: ts.CallExpression;
  readonly methodNode: ts.Node;
  readonly line: number;
  readonly violations: PaginationViolation[];
};

function checkSqliteAllCall(
  context: CallCheckContext,
  receiverExpr: ts.Expression,
): void {
  const { filePath, sourceFile, lines, scopes, call, methodNode, line } =
    context;
  const receiver = unwrapExpression(receiverExpr);
  const directQuery = sqliteQueryArgument(receiver);
  if (directQuery !== null) {
    if (
      !sqlContainsLimit(directQuery.sqlArg, scopes) &&
      !hasBoundedComment(sourceFile, lines, call, methodNode)
    ) {
      context.violations.push({
        file: filePath,
        line,
        rule: "sqlite-unbounded-all",
        message:
          "SQLite .all() query must include LIMIT or a preceding `// bounded-small-table: <reason>` comment",
      });
    }
    return;
  }
  if (!ts.isIdentifier(receiver)) return;
  const bound = lookupStatementVar(receiver.text, scopes);
  if (
    bound !== null &&
    !sqlContainsLimit(bound.sqlArg ?? undefined, scopes) &&
    !hasBoundedComment(sourceFile, lines, call, methodNode)
  ) {
    context.violations.push({
      file: filePath,
      line,
      rule: "sqlite-unbounded-all",
      message: `Prepared SQLite statement \`${receiver.text}.all()\` must include LIMIT or a preceding \`// bounded-small-table: <reason>\` comment`,
    });
  }
}

function checkCallExpression(options: {
  readonly filePath: string;
  readonly sourceFile: ts.SourceFile;
  readonly lines: readonly string[];
  readonly scopes: readonly ScopeFrame[];
  readonly call: ts.CallExpression;
  readonly violations: PaginationViolation[];
}): void {
  const { filePath, sourceFile, lines, scopes, call, violations } = options;
  if (!ts.isPropertyAccessExpression(call.expression)) return;
  const methodName = call.expression.name.text;
  const methodNode = call.expression.name;
  const line =
    sourceFile.getLineAndCharacterOfPosition(methodNode.getStart(sourceFile))
      .line + 1;

  if (methodName === "all") {
    checkSqliteAllCall(
      {
        filePath,
        sourceFile,
        lines,
        scopes,
        call,
        methodNode,
        line,
        violations,
      },
      call.expression.expression,
    );
    return;
  }

  if (
    methodName === "findMany" &&
    !hasTakeProperty(call.arguments[0]) &&
    !hasBoundedComment(sourceFile, lines, call, methodNode)
  ) {
    violations.push({
      file: filePath,
      line,
      rule: "prisma-unbounded-find-many",
      message:
        "Prisma .findMany() call must include `take` or a preceding `// bounded-small-table: <reason>` comment",
    });
  }
}

function createsLexicalScope(node: ts.Node): boolean {
  return (
    ts.isBlock(node) ||
    ts.isFunctionLike(node) ||
    ts.isForStatement(node) ||
    ts.isForOfStatement(node) ||
    ts.isForInStatement(node)
  );
}

/**
 * Parses one TypeScript migration source file and reports every unbounded
 * SQLite `.all()` or Prisma `.findMany()` call without a `bounded-small-table`
 * justification comment.
 */
export function analyzeMigrationSource(
  filePath: string,
  content: string,
): PaginationViolation[] {
  const sourceFile = ts.createSourceFile(
    filePath,
    content,
    ts.ScriptTarget.Latest,
    true,
  );
  const lines = content.split(/\r?\n/u);
  const violations: PaginationViolation[] = [];
  const scopes: ScopeFrame[] = [{ statements: new Map(), strings: new Map() }];

  const visit = (node: ts.Node): void => {
    const pushed = createsLexicalScope(node);
    if (pushed) {
      scopes.push({ statements: new Map(), strings: new Map() });
    }
    if (ts.isVariableDeclaration(node)) {
      recordDeclaration(node, scopes);
    }
    if (ts.isCallExpression(node)) {
      checkCallExpression({
        filePath,
        sourceFile,
        lines,
        scopes,
        call: node,
        violations,
      });
    }
    ts.forEachChild(node, visit);
    if (pushed) {
      scopes.pop();
    }
  };

  visit(sourceFile);
  return violations;
}
