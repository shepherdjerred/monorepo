import ts from "typescript";

function isCopy(value: string): boolean {
  return value.length >= 8 && value.includes(" ");
}

/** Read literal values only. Never load a module from the inspected tree. */
export function copyLiterals(path: string, source: string): Set<string> {
  const labels = new Set<string>();
  function visit(node: ts.Node): void {
    if (
      ts.isImportDeclaration(node) ||
      ts.isImportEqualsDeclaration(node) ||
      ts.isExportDeclaration(node) ||
      ts.isTypeNode(node) ||
      ts.isTaggedTemplateExpression(node)
    ) {
      return;
    }
    if (
      ts.isCallExpression(node) &&
      (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
        (ts.isIdentifier(node.expression) &&
          node.expression.text === "require"))
    ) {
      return;
    }
    if (ts.isPropertyAssignment(node)) {
      visit(node.initializer);
      return;
    }
    if (ts.isStringLiteralLike(node) && isCopy(node.text)) {
      labels.add(node.text);
    }
    ts.forEachChild(node, visit);
  }
  visit(ts.createSourceFile(path, source, ts.ScriptTarget.Latest));
  return labels;
}

type Action = { label: string; line: number; prefix: boolean };

function roleName(expression: ts.Expression): ts.Expression | undefined {
  if (
    !ts.isCallExpression(expression) ||
    expression.arguments.length > 0 ||
    !ts.isPropertyAccessExpression(expression.expression) ||
    !["click", "check"].includes(expression.expression.name.text) ||
    ts.isOptionalChain(expression)
  ) {
    return undefined;
  }
  const locator = expression.expression.expression;
  if (
    !ts.isCallExpression(locator) ||
    !ts.isPropertyAccessExpression(locator.expression) ||
    locator.expression.name.text !== "getByRole" ||
    ts.isOptionalChain(locator)
  ) {
    return undefined;
  }
  return locatorName(locator);
}

function locatorName(locator: ts.CallExpression): ts.Expression | undefined {
  const [role, options] = locator.arguments;
  if (
    role === undefined ||
    options === undefined ||
    locator.arguments.length !== 2 ||
    !ts.isStringLiteralLike(role) ||
    !ts.isObjectLiteralExpression(options) ||
    options.properties.length !== 1
  ) {
    return undefined;
  }
  const [name] = options.properties;
  if (
    name !== undefined &&
    ts.isPropertyAssignment(name) &&
    ts.isIdentifier(name.name) &&
    name.name.text === "name"
  ) {
    return name.initializer;
  }
  return undefined;
}

function labelOf(name: ts.Expression): Omit<Action, "line"> | undefined {
  if (ts.isStringLiteralLike(name) && isCopy(name.text)) {
    return { label: name.text, prefix: false };
  }
  if (!ts.isRegularExpressionLiteral(name)) return undefined;
  // Read a literal phrase without compiling a pattern from the working tree.
  const match = /^\/(\^?)([\p{L}\p{N} '’-]+)\/u$/u.exec(name.text);
  if (match === null) return undefined;
  const label = match[2];
  if (label === undefined || !isCopy(label)) return undefined;
  return { label, prefix: match[1] === "^" };
}

function testBody(node: ts.CallExpression): ts.Block | undefined {
  const [title, callback] = node.arguments;
  if (
    title === undefined ||
    callback === undefined ||
    node.arguments.length !== 2 ||
    !ts.isStringLiteralLike(title) ||
    !(ts.isArrowFunction(callback) || ts.isFunctionExpression(callback)) ||
    callback.modifiers?.some((m) => m.kind === ts.SyntaxKind.AsyncKeyword) !==
      true ||
    !ts.isBlock(callback.body)
  ) {
    return undefined;
  }
  return callback.body;
}

/** Only direct, awaited actions in a test body point to a reliable test line. */
export function browserActions(path: string, source: string): Action[] {
  const file = ts.createSourceFile(path, source, ts.ScriptTarget.Latest);
  const actions: Action[] = [];
  function visit(node: ts.Node): void {
    if (
      !ts.isCallExpression(node) ||
      !ts.isIdentifier(node.expression) ||
      node.expression.text !== "test"
    ) {
      ts.forEachChild(node, visit);
      return;
    }
    const body = testBody(node);
    if (body === undefined) return;
    const line =
      file.getLineAndCharacterOfPosition(node.getStart(file)).line + 1;
    for (const statement of body.statements) {
      if (
        !ts.isExpressionStatement(statement) ||
        !ts.isAwaitExpression(statement.expression)
      ) {
        continue;
      }
      const name = roleName(statement.expression.expression);
      if (name === undefined) continue;
      const action = labelOf(name);
      if (action !== undefined) actions.push({ ...action, line });
    }
  }
  visit(file);
  return actions;
}
