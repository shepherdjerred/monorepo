import {
  AST_NODE_TYPES,
  ESLintUtils,
  type TSESTree,
} from "@typescript-eslint/utils";

const createRule = ESLintUtils.RuleCreator(
  (name) =>
    `https://github.com/shepherdjerred/monorepo/tree/main/packages/oxlint-config/src/rules/${name}/index.ts`,
);

const TEST_OR_FIXTURE_PATH_RE =
  /\.(?:test|spec|test-fixtures)\.[cm]?[jt]sx?$|(?:^|\/)(?:test|tests|testing|__tests__|fixtures|__fixtures__|test-fixtures|e2e)\//u;

function isCatchMember(callee: TSESTree.Expression): boolean {
  if (callee.type !== AST_NODE_TYPES.MemberExpression) {
    return false;
  }
  if (
    !callee.computed &&
    callee.property.type === AST_NODE_TYPES.Identifier &&
    callee.property.name === "catch"
  ) {
    return true;
  }
  return (
    callee.computed &&
    callee.property.type === AST_NODE_TYPES.Literal &&
    callee.property.value === "catch"
  );
}

function isSideEffectFreeVoidOperand(node: TSESTree.Expression): boolean {
  if (node.type === AST_NODE_TYPES.Literal) {
    return true;
  }
  if (node.type === AST_NODE_TYPES.Identifier && node.name === "undefined") {
    return true;
  }
  if (
    node.type === AST_NODE_TYPES.UnaryExpression &&
    node.operator === "void"
  ) {
    return isSideEffectFreeVoidOperand(node.argument);
  }
  return false;
}

function isSilentReturnValue(node: TSESTree.Expression): boolean {
  if (node.type === AST_NODE_TYPES.Identifier && node.name === "undefined") {
    return true;
  }
  if (
    node.type === AST_NODE_TYPES.Literal &&
    (node.value === null || node.value === false)
  ) {
    return true;
  }
  return (
    node.type === AST_NODE_TYPES.UnaryExpression &&
    node.operator === "void" &&
    isSideEffectFreeVoidOperand(node.argument)
  );
}

function isSilentCatchCallback(node: TSESTree.CallExpressionArgument): boolean {
  if (
    node.type !== AST_NODE_TYPES.ArrowFunctionExpression &&
    node.type !== AST_NODE_TYPES.FunctionExpression
  ) {
    return false;
  }
  if (node.body.type !== AST_NODE_TYPES.BlockStatement) {
    return isSilentReturnValue(node.body);
  }
  const { body } = node.body;
  if (body.length === 0) {
    return true;
  }
  if (body.length === 1) {
    const [stmt] = body;
    if (stmt?.type === AST_NODE_TYPES.ReturnStatement) {
      return stmt.argument === null || isSilentReturnValue(stmt.argument);
    }
  }
  return false;
}

export const noSwallowedCatch = createRule({
  name: "no-swallowed-catch",
  meta: {
    type: "problem",
    docs: {
      description:
        "Disallow empty catch blocks (including comment-only blocks) and silent `.catch(() => {})` / `.catch(() => undefined | null | false)` promise swallowers in non-test code.",
    },
    messages: {
      emptyCatchBlock:
        "Do not silently swallow errors in an empty `catch` block. Log the error with context, rethrow it, or handle a specific expected error type.",
      silentPromiseCatch:
        "Do not silently swallow promise rejections in `.catch(...)`. Log the error with context, rethrow it, or handle a specific expected error type.",
    },
    schema: [],
    defaultOptions: [],
  },
  create(context) {
    const normalizedPath = context.filename.replaceAll("\\", "/");
    if (TEST_OR_FIXTURE_PATH_RE.test(normalizedPath)) {
      return {};
    }

    return {
      CatchClause(node: TSESTree.CatchClause) {
        if (node.body.body.length === 0) {
          context.report({
            node,
            messageId: "emptyCatchBlock",
          });
        }
      },
      CallExpression(node: TSESTree.CallExpression) {
        if (!isCatchMember(node.callee)) {
          return;
        }
        const [handler] = node.arguments;
        if (handler !== undefined && isSilentCatchCallback(handler)) {
          context.report({
            node,
            messageId: "silentPromiseCatch",
          });
        }
      },
    };
  },
});
