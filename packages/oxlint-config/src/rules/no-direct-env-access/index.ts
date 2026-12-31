import {
  AST_NODE_TYPES,
  ESLintUtils,
  type TSESTree,
} from "@typescript-eslint/utils";

const createRule = ESLintUtils.RuleCreator(
  (name) =>
    `https://github.com/shepherdjerred/monorepo/tree/main/packages/oxlint-config/src/rules/${name}/index.ts`,
);

/**
 * Paths where direct `process.env` / `Bun.env` reads are legitimately allowed
 * per AGENTS.md ("environment variables are for credentials and bootstrap only"):
 * - tests and fixtures
 * - typed config, env, bootstrap, observability, and instrumentation modules
 * - CLI, build, and repository tooling scripts
 */
const EXEMPT_PATH_RE =
  /\.(?:test|spec|test-fixtures)\.[cm]?[jt]sx?$|\.config\.[cm]?[jt]sx?$|(?:^|\/)(?:test|tests|testing|__tests__|fixtures|__fixtures__|e2e|test-fixtures|config|scripts|ci)\/|(?:^|\/)(?:config|env|bootstrap|observability|instrumentation)\.[cm]?[jt]sx?$|(?:^|\/)packages\/(?:config|toolkit|dotfiles)\//u;

function staticKeyName(
  key: TSESTree.Expression | TSESTree.PrivateIdentifier,
  computed: boolean,
): string | null {
  if (!computed && key.type === AST_NODE_TYPES.Identifier) {
    return key.name;
  }
  if (key.type === AST_NODE_TYPES.Literal && typeof key.value === "string") {
    return key.value;
  }
  return null;
}

function globalIdentName(node: TSESTree.Node): "process" | "Bun" | null {
  if (node.type === AST_NODE_TYPES.Identifier) {
    if (node.name === "process" || node.name === "Bun") {
      return node.name;
    }
    return null;
  }
  if (
    node.type === AST_NODE_TYPES.MemberExpression &&
    node.object.type === AST_NODE_TYPES.Identifier &&
    node.object.name === "globalThis"
  ) {
    const name = staticKeyName(node.property, node.computed);
    if (name === "process" || name === "Bun") {
      return name;
    }
  }
  return null;
}

function envSourceName(node: TSESTree.Node): "process.env" | "Bun.env" | null {
  const target =
    node.type === AST_NODE_TYPES.ChainExpression ? node.expression : node;
  if (target.type !== AST_NODE_TYPES.MemberExpression) {
    return null;
  }
  if (staticKeyName(target.property, target.computed) !== "env") {
    return null;
  }
  const root = globalIdentName(target.object);
  return root === null ? null : `${root}.env`;
}

function isOnlyNodeEnvPattern(pattern: TSESTree.ObjectPattern): boolean {
  return (
    pattern.properties.length > 0 &&
    pattern.properties.every(
      (prop) =>
        prop.type === AST_NODE_TYPES.Property &&
        staticKeyName(prop.key, prop.computed) === "NODE_ENV",
    )
  );
}

export const noDirectEnvAccess = createRule({
  name: "no-direct-env-access",
  meta: {
    type: "problem",
    docs: {
      description:
        "Disallow direct process.env and Bun.env reads outside typed config, bootstrap, test, and script modules.",
    },
    messages: {
      noDirectEnvAccess:
        "Direct {{source}} access is disallowed in application code. Parse environment variables in a typed config/bootstrap module (e.g. config.ts, env.ts, or @shepherdjerred/config) and pass typed configuration in.",
    },
    schema: [],
    defaultOptions: [],
  },
  create(context) {
    const normalizedPath = context.filename.replaceAll("\\", "/");
    if (EXEMPT_PATH_RE.test(normalizedPath)) {
      return {};
    }

    return {
      MemberExpression(node: TSESTree.MemberExpression) {
        const source = envSourceName(node);
        if (source === null) {
          return;
        }

        const usageNode: TSESTree.Node =
          node.parent.type === AST_NODE_TYPES.ChainExpression
            ? node.parent
            : node;
        const usageParent = usageNode.parent;

        if (
          usageParent.type === AST_NODE_TYPES.MemberExpression &&
          usageParent.object === usageNode
        ) {
          if (
            staticKeyName(usageParent.property, usageParent.computed) ===
            "NODE_ENV"
          ) {
            return;
          }
          context.report({
            node: usageParent,
            messageId: "noDirectEnvAccess",
            data: { source },
          });
          return;
        }

        if (
          usageParent.type === AST_NODE_TYPES.VariableDeclarator &&
          usageParent.init === usageNode &&
          usageParent.id.type === AST_NODE_TYPES.ObjectPattern
        ) {
          if (isOnlyNodeEnvPattern(usageParent.id)) {
            return;
          }
          context.report({
            node: usageParent,
            messageId: "noDirectEnvAccess",
            data: { source },
          });
          return;
        }

        if (
          usageParent.type === AST_NODE_TYPES.AssignmentExpression &&
          usageParent.right === usageNode &&
          usageParent.left.type === AST_NODE_TYPES.ObjectPattern
        ) {
          if (isOnlyNodeEnvPattern(usageParent.left)) {
            return;
          }
          context.report({
            node: usageParent,
            messageId: "noDirectEnvAccess",
            data: { source },
          });
          return;
        }

        context.report({
          node,
          messageId: "noDirectEnvAccess",
          data: { source },
        });
      },
    };
  },
});
