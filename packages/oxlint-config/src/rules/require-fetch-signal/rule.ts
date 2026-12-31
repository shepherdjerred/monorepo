import {
  AST_NODE_TYPES,
  ESLintUtils,
  type TSESTree,
} from "@typescript-eslint/utils";

const createRule = ESLintUtils.RuleCreator(
  (name) =>
    `https://github.com/shepherdjerred/monorepo/tree/main/packages/oxlint-config/src/rules/${name}.ts`,
);

const TEST_OR_FIXTURE_PATH_RE =
  /\.(?:test|spec|test-fixtures)\.[cm]?[jt]sx?$|(?:^|[/\\])(?:test|tests|testing|integration|__tests__|__fixtures__)[/\\]|[/\\]test-database\.[cm]?[jt]s$/u;

const GLOBAL_OBJECTS = new Set(["globalThis", "window"]);

function propName(member: TSESTree.MemberExpression): string | null {
  if (!member.computed && member.property.type === AST_NODE_TYPES.Identifier) {
    return member.property.name;
  }
  if (
    member.computed &&
    member.property.type === AST_NODE_TYPES.Literal &&
    typeof member.property.value === "string"
  ) {
    return member.property.value;
  }
  return null;
}

function isGlobalFetch(callee: TSESTree.Expression): boolean {
  if (callee.type === AST_NODE_TYPES.Identifier && callee.name === "fetch") {
    return true;
  }
  return (
    callee.type === AST_NODE_TYPES.MemberExpression &&
    callee.object.type === AST_NODE_TYPES.Identifier &&
    GLOBAL_OBJECTS.has(callee.object.name) &&
    propName(callee) === "fetch"
  );
}

function isSignalProperty(prop: TSESTree.ObjectLiteralElement): boolean {
  if (prop.type === AST_NODE_TYPES.SpreadElement) {
    return true;
  }
  if (
    !prop.computed &&
    prop.key.type === AST_NODE_TYPES.Identifier &&
    prop.key.name === "signal"
  ) {
    return true;
  }
  return (
    prop.key.type === AST_NODE_TYPES.Literal && prop.key.value === "signal"
  );
}

function isNullishInit(init: TSESTree.CallExpressionArgument): boolean {
  return (
    (init.type === AST_NODE_TYPES.Identifier && init.name === "undefined") ||
    (init.type === AST_NODE_TYPES.Literal && init.value === null)
  );
}

export const requireFetchSignal = createRule({
  name: "require-fetch-signal",
  meta: {
    type: "problem",
    docs: {
      description:
        "Require an explicit `signal` option (e.g. `AbortSignal.timeout(...)` or a caller `AbortSignal`) on non-test `fetch()` calls.",
    },
    messages: {
      missingSignal:
        "Pass an explicit `signal` option to `fetch()` (e.g. `{ signal: AbortSignal.timeout(30_000) }` or a caller-provided `AbortSignal`) so requests cannot hang indefinitely.",
    },
    schema: [],
    defaultOptions: [],
  },
  create(context) {
    if (TEST_OR_FIXTURE_PATH_RE.test(context.filename)) return {};
    return {
      CallExpression(node: TSESTree.CallExpression) {
        if (!isGlobalFetch(node.callee)) return;
        const [first, init] = node.arguments;
        if (first === undefined) return;
        if (first.type === AST_NODE_TYPES.SpreadElement) return;
        if (init === undefined || isNullishInit(init)) {
          context.report({ node, messageId: "missingSignal" });
          return;
        }
        if (init.type !== AST_NODE_TYPES.ObjectExpression) return;
        if (!init.properties.some(isSignalProperty)) {
          context.report({ node, messageId: "missingSignal" });
        }
      },
    };
  },
});
