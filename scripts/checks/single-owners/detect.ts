/**
 * Finds occurrences of a single-owner concept in one parsed source file. Each
 * detector returns the 1-based line of every occurrence. They read the syntax
 * tree, so a mention in a comment or a string is not an occurrence.
 */

import ts from "typescript";

export type Detector = (file: ts.SourceFile) => readonly number[];

export function parseSource(path: string, text: string): ts.SourceFile {
  return ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true);
}

function walk(node: ts.Node, visit: (node: ts.Node) => void): void {
  visit(node);
  ts.forEachChild(node, (child) => {
    walk(child, visit);
  });
}

function some(root: ts.Node, matches: (node: ts.Node) => boolean): boolean {
  return (
    matches(root) ||
    ts.forEachChild(root, (child) => some(child, matches) || undefined) === true
  );
}

function linesWhere(
  file: ts.SourceFile,
  matches: (node: ts.Node) => boolean,
): number[] {
  const lines: number[] = [];
  walk(file, (node) => {
    if (matches(node)) {
      lines.push(
        file.getLineAndCharacterOfPosition(node.getStart(file)).line + 1,
      );
    }
  });
  return lines;
}

/** `exported`, plus every local name the file imports one of them under. */
function withImportAliases(
  file: ts.SourceFile,
  exported: readonly string[],
): ReadonlySet<string> {
  const names = new Set(exported);
  walk(file, (node) => {
    if (
      ts.isImportSpecifier(node) &&
      node.propertyName !== undefined &&
      exported.includes(node.propertyName.text)
    ) {
      names.add(node.name.text);
    }
  });
  return names;
}

function unwrapped(node: ts.Expression): ts.Expression {
  return ts.isParenthesizedExpression(node) ? unwrapped(node.expression) : node;
}

function isXor(node: ts.Expression): boolean {
  const inner = unwrapped(node);
  return (
    ts.isBinaryExpression(inner) &&
    inner.operatorToken.kind === ts.SyntaxKind.CaretToken
  );
}

/** `difference |= a ^ b`: the accumulator of a hand-rolled comparison. */
function accumulatesXor(node: ts.Node): boolean {
  if (!ts.isBinaryExpression(node)) return false;
  const operator = node.operatorToken.kind;
  return (
    (operator === ts.SyntaxKind.BarEqualsToken ||
      operator === ts.SyntaxKind.BarToken) &&
    (isXor(node.left) || isXor(node.right))
  );
}

/**
 * Every use of `timingSafeEqual` outside an import, under any imported name,
 * and every hand-rolled XOR comparison.
 */
export const constantTimeComparisons: Detector = (file) => {
  const names = withImportAliases(file, ["timingSafeEqual"]);
  return linesWhere(
    file,
    (node) =>
      accumulatesXor(node) ||
      (ts.isIdentifier(node) &&
        names.has(node.text) &&
        !ts.isImportSpecifier(node.parent)),
  );
};

/** Every `new Hono(` or `new OpenAPIHono(`, under any imported name. */
export const honoConstructions: Detector = (file) => {
  const names = withImportAliases(file, ["Hono", "OpenAPIHono"]);
  return linesWhere(file, (node) => {
    if (!ts.isNewExpression(node)) return false;
    const constructed = ts.isPropertyAccessExpression(node.expression)
      ? node.expression.name
      : node.expression;
    return ts.isIdentifier(constructed) && names.has(constructed.text);
  });
};

/** The variables `ERRORS_DSN` and `TEMPORAL_ERRORS_DSN` replace. */
const LEGACY_ERRORS_DSN = /^(?:TEMPORAL_)?BUGSINK_DSN$/u;

/** The Zod methods that take an object of field schemas. */
const SCHEMA_METHODS = new Set([
  "extend",
  "looseObject",
  "object",
  "safeExtend",
  "strictObject",
]);

/** Whether `node` is the object of field schemas in a Zod call, without `key`. */
function isSchemaWithoutKey(node: ts.Node, key: string): boolean {
  return (
    ts.isObjectLiteralExpression(node) &&
    ts.isCallExpression(node.parent) &&
    ts.isPropertyAccessExpression(node.parent.expression) &&
    SCHEMA_METHODS.has(node.parent.expression.name.text) &&
    !node.properties.some(
      ({ name }) =>
        name !== undefined &&
        (ts.isIdentifier(name) || ts.isStringLiteralLike(name)) &&
        name.text === key,
    )
  );
}

/**
 * Every use of a legacy DSN name as a value: `env["BUGSINK_DSN"]`,
 * `env.BUGSINK_DSN`, `get("BUGSINK_DSN")` or a destructured binding. An object
 * key only sets or declares the variable, so it is not a use, except in a
 * schema without the new name: that drops the new name from the parsed config.
 */
export const legacyErrorsDsnReads: Detector = (file) =>
  linesWhere(file, (node) => {
    if (
      !(ts.isIdentifier(node) || ts.isStringLiteralLike(node)) ||
      !LEGACY_ERRORS_DSN.test(node.text)
    ) {
      return false;
    }
    const { parent } = node;
    const isKey =
      (ts.isPropertyAssignment(parent) || ts.isPropertySignature(parent)) &&
      parent.name === node;
    return (
      !isKey ||
      isSchemaWithoutKey(parent.parent, node.text.replace("BUGSINK", "ERRORS"))
    );
  });

const OBJECT_KEYS = /\bObject\s*\.\s*(?:entries|keys)\s*\(/u;

/** Whether `body` sorts an object's keys, directly or through a variable. */
function sortsObjectKeys(body: ts.Node): boolean {
  const keyLists = new Set<string>();
  walk(body, (node) => {
    if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      node.initializer !== undefined &&
      ts.isCallExpression(node.initializer) &&
      OBJECT_KEYS.test(node.initializer.getText())
    ) {
      keyLists.add(node.name.text);
    }
  });
  return some(body, (node) => {
    if (
      !ts.isCallExpression(node) ||
      !ts.isPropertyAccessExpression(node.expression) ||
      !["sort", "toSorted"].includes(node.expression.name.text)
    ) {
      return false;
    }
    const sorted = node.expression.expression;
    return (
      OBJECT_KEYS.test(sorted.getText()) ||
      some(sorted, (part) => ts.isIdentifier(part) && keyLists.has(part.text))
    );
  });
}

/** Whether `body` calls `name`, or hands it to another call (`.map(name)`). */
function recurses(body: ts.Node, name: string): boolean {
  const isSelf = (node: ts.Expression): boolean =>
    (ts.isIdentifier(node) && node.text === name) ||
    (ts.isPropertyAccessExpression(node) &&
      node.expression.kind === ts.SyntaxKind.ThisKeyword &&
      node.name.text === name);
  return some(
    body,
    (node) =>
      ts.isCallExpression(node) &&
      (isSelf(node.expression) || node.arguments.some((item) => isSelf(item))),
  );
}

type NamedFunction = Readonly<{ name: string | undefined; body: ts.Node }>;

/** A function with a body, and the name it is declared or assigned under. */
function namedFunction(node: ts.Node): NamedFunction | undefined {
  if (
    !(
      ts.isFunctionDeclaration(node) ||
      ts.isFunctionExpression(node) ||
      ts.isArrowFunction(node) ||
      ts.isMethodDeclaration(node)
    ) ||
    node.body === undefined
  ) {
    return undefined;
  }
  const { body, parent } = node;
  const name =
    (ts.isVariableDeclaration(parent) ||
      ts.isPropertyAssignment(parent) ||
      ts.isPropertyDeclaration(parent)) &&
    parent.initializer === node
      ? parent.name
      : node.name;
  return {
    name: name !== undefined && ts.isIdentifier(name) ? name.text : undefined,
    body,
  };
}

/** The second argument of each `JSON.stringify` call. */
function stringifyReplacers(file: ts.SourceFile): ReadonlySet<ts.Node> {
  const replacers = new Set<ts.Node>();
  walk(file, (node) => {
    if (
      ts.isCallExpression(node) &&
      node.expression.getText(file) === "JSON.stringify" &&
      node.arguments[1] !== undefined
    ) {
      replacers.add(node.arguments[1]);
    }
  });
  return replacers;
}

/**
 * Every function that puts object keys in order at every depth: it sorts them
 * and calls itself, or it sorts them as a `JSON.stringify` replacer. The shape
 * is matched, not the name, because half the copies are not called canonical.
 */
export const canonicalSerialisers: Detector = (file) => {
  const replacers = stringifyReplacers(file);
  const replacerNames = new Set(
    [...replacers]
      .filter((node) => ts.isIdentifier(node))
      .map((node) => node.text),
  );
  return linesWhere(file, (node) => {
    const candidate = namedFunction(node);
    if (candidate === undefined) return false;
    const { name, body } = candidate;
    const everyDepth =
      replacers.has(node) ||
      (name !== undefined && (replacerNames.has(name) || recurses(body, name)));
    return everyDepth && sortsObjectKeys(body);
  });
};
