import {
  AST_NODE_TYPES,
  ESLintUtils,
  type TSESTree,
} from "@typescript-eslint/utils";

const createRule = ESLintUtils.RuleCreator(
  (name) =>
    `https://github.com/shepherdjerred/monorepo/tree/main/packages/oxlint-config/src/rules/${name}/rule.ts`,
);

const TEST_OR_FIXTURE_PATH_RE =
  /\.(?:test|spec|test-fixtures|test-support)\.[cm]?[jt]sx?$|(?:^|[/\\])(?:test|tests|testing|integration|__tests__|fixtures|__fixtures__|test-fixtures|e2e)[/\\]|[/\\]test-database\.[cm]?[jt]s$/u;

const GLOBAL_OBJECTS = new Set(["globalThis", "window"]);
const ZOD_PARSE_METHODS = new Set([
  "parse",
  "safeParse",
  "parseAsync",
  "safeParseAsync",
]);
const NON_PARSING_JSON_RECEIVERS = new Set(["z", "format"]);

function memberName(member: TSESTree.MemberExpression): string | null {
  const { computed, property } = member;
  if (!computed) {
    return property.type === AST_NODE_TYPES.Identifier ? property.name : null;
  }
  return property.type === AST_NODE_TYPES.Literal &&
    typeof property.value === "string"
    ? property.value
    : null;
}

function receiverName(expr: TSESTree.Expression): string | null {
  if (expr.type === AST_NODE_TYPES.Identifier) return expr.name;
  if (expr.type === AST_NODE_TYPES.MemberExpression) return memberName(expr);
  return null;
}

function isJsonParseCall(callee: TSESTree.Expression): boolean {
  if (
    callee.type !== AST_NODE_TYPES.MemberExpression ||
    memberName(callee) !== "parse"
  ) {
    return false;
  }
  if (
    callee.object.type === AST_NODE_TYPES.Identifier &&
    callee.object.name === "JSON"
  ) {
    return true;
  }
  return (
    callee.object.type === AST_NODE_TYPES.MemberExpression &&
    callee.object.object.type === AST_NODE_TYPES.Identifier &&
    GLOBAL_OBJECTS.has(callee.object.object.name) &&
    memberName(callee.object) === "JSON"
  );
}

function isZeroArgJsonCall(node: TSESTree.CallExpression): boolean {
  if (node.arguments.length > 0) return false;
  if (node.callee.type !== AST_NODE_TYPES.MemberExpression) return false;
  if (memberName(node.callee) !== "json") return false;
  const receiver = receiverName(node.callee.object);
  return receiver === null || !NON_PARSING_JSON_RECEIVERS.has(receiver);
}

function unwrapBoundaryExpression(
  node: TSESTree.Expression,
): TSESTree.Expression {
  let current: TSESTree.Expression = node;
  for (;;) {
    const { parent } = current;
    if (
      parent.type === AST_NODE_TYPES.AwaitExpression ||
      parent.type === AST_NODE_TYPES.ChainExpression
    ) {
      current = parent;
      continue;
    }
    if (
      parent.type === AST_NODE_TYPES.MemberExpression &&
      parent.object === current &&
      memberName(parent) === "catch" &&
      parent.parent.type === AST_NODE_TYPES.CallExpression &&
      parent.parent.callee === parent
    ) {
      current = parent.parent;
      continue;
    }
    break;
  }
  return current;
}

function isUnknownTypedIdentifier(id: TSESTree.BindingName): boolean {
  return (
    id.type === AST_NODE_TYPES.Identifier &&
    id.typeAnnotation?.typeAnnotation.type === AST_NODE_TYPES.TSUnknownKeyword
  );
}

function hasUnknownDeclarationInStatements(
  statements: readonly TSESTree.Statement[],
  name: string,
): boolean {
  for (const stmt of statements) {
    if (stmt.type !== AST_NODE_TYPES.VariableDeclaration) continue;
    for (const decl of stmt.declarations) {
      if (
        decl.id.type === AST_NODE_TYPES.Identifier &&
        decl.id.name === name &&
        isUnknownTypedIdentifier(decl.id)
      ) {
        return true;
      }
    }
  }
  return false;
}

function isDeclaredUnknownInScope(name: string, start: TSESTree.Node): boolean {
  let current: TSESTree.Node | null | undefined = start.parent;
  while (current != null) {
    if (
      (current.type === AST_NODE_TYPES.BlockStatement ||
        current.type === AST_NODE_TYPES.Program) &&
      hasUnknownDeclarationInStatements(current.body, name)
    ) {
      return true;
    }
    if (
      current.type === AST_NODE_TYPES.SwitchCase &&
      hasUnknownDeclarationInStatements(current.consequent, name)
    ) {
      return true;
    }
    current = current.parent;
  }
  return false;
}

function isValidatedAtBoundary(node: TSESTree.CallExpression): boolean {
  const expr = unwrapBoundaryExpression(node);
  const { parent } = expr;
  if (
    parent.type === AST_NODE_TYPES.CallExpression &&
    parent.callee.type === AST_NODE_TYPES.MemberExpression &&
    parent.arguments.some((arg) => arg === expr)
  ) {
    const method = memberName(parent.callee);
    if (method !== null && ZOD_PARSE_METHODS.has(method)) {
      return true;
    }
  }
  if (
    parent.type === AST_NODE_TYPES.VariableDeclarator &&
    parent.init === expr &&
    isUnknownTypedIdentifier(parent.id)
  ) {
    return true;
  }
  if (
    parent.type === AST_NODE_TYPES.AssignmentExpression &&
    parent.right === expr &&
    parent.left.type === AST_NODE_TYPES.Identifier &&
    isDeclaredUnknownInScope(parent.left.name, parent)
  ) {
    return true;
  }
  return false;
}

export const requireZodAtJsonBoundary = createRule({
  name: "require-zod-at-json-boundary",
  meta: {
    type: "problem",
    docs: {
      description:
        "Require `JSON.parse()` and zero-argument `.json()` calls in non-test code to be validated directly with Zod (`.parse()` / `.safeParse()` / `.parseAsync()` / `.safeParseAsync()`) or bound to an explicit `unknown` variable.",
    },
    messages: {
      unvalidatedJson:
        "Validate `{{call}}` at the boundary with a Zod schema (`Schema.parse(...)` / `Schema.safeParse(...)`) or bind it to an explicit `unknown` variable before narrowing.",
    },
    schema: [],
    defaultOptions: [],
  },
  create(context) {
    if (TEST_OR_FIXTURE_PATH_RE.test(context.filename)) return {};
    return {
      CallExpression(node: TSESTree.CallExpression) {
        const call = isJsonParseCall(node.callee)
          ? "JSON.parse()"
          : isZeroArgJsonCall(node)
            ? ".json()"
            : null;
        if (call === null) return;
        if (isValidatedAtBoundary(node)) return;
        context.report({
          node,
          messageId: "unvalidatedJson",
          data: { call },
        });
      },
    };
  },
});
