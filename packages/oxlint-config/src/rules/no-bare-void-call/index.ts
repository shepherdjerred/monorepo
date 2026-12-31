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

const JSX_FILE_RE = /\.[jt]sx$/iu;

export const noBareVoidCall = createRule({
  name: "no-bare-void-call",
  meta: {
    type: "problem",
    docs: {
      description:
        "Disallow bare `void fn()` call statements in non-test, non-React `.ts` files so async work is awaited or explicitly attached to error handling.",
    },
    messages: {
      noBareVoidCall:
        "Do not discard a call result with a bare `void fn()` statement in non-React code. Await the promise or attach explicit error handling/lifecycle tracking instead.",
    },
    schema: [],
    defaultOptions: [],
  },
  create(context) {
    const normalizedPath = context.filename.replaceAll("\\", "/");
    if (
      TEST_OR_FIXTURE_PATH_RE.test(normalizedPath) ||
      JSX_FILE_RE.test(normalizedPath)
    ) {
      return {};
    }

    return {
      ExpressionStatement(node: TSESTree.ExpressionStatement) {
        const { expression } = node;
        if (
          expression.type !== AST_NODE_TYPES.UnaryExpression ||
          expression.operator !== "void"
        ) {
          return;
        }
        const target =
          expression.argument.type === AST_NODE_TYPES.ChainExpression
            ? expression.argument.expression
            : expression.argument;
        if (target.type === AST_NODE_TYPES.CallExpression) {
          context.report({
            node,
            messageId: "noBareVoidCall",
          });
        }
      },
    };
  },
});
