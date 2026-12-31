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
    const name = propName(node);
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
  if (propName(target) !== "env") {
    return null;
  }
  const root = globalIdentName(target.object);
  return root === null ? null : `${root}.env`;
}

function isOnlyNodeEnvPattern(pattern: TSESTree.ObjectPattern): boolean {
  if (pattern.properties.length === 0) {
    return false;
  }
  return pattern.properties.every((prop) => {
    if (prop.type !== AST_NODE_TYPES.Property) {
      return false;
    }
    if (
      !prop.computed &&
      prop.key.type === AST_NODE_TYPES.Identifier &&
      prop.key.name === "NODE_ENV"
    ) {
      return true;
    }
    return (
      prop.key.type === AST_NODE_TYPES.Literal && prop.key.value === "NODE_ENV"
    );
  });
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
        const source = envSourceName(node.object);
        if (source === null || propName(node) === "NODE_ENV") {
          return;
        }
        context.report({
          node,
          messageId: "noDirectEnvAccess",
          data: { source },
        });
      },
      VariableDeclarator(node: TSESTree.VariableDeclarator) {
        if (
          node.id.type !== AST_NODE_TYPES.ObjectPattern ||
          node.init === null
        ) {
          return;
        }
        const source = envSourceName(node.init);
        if (source === null || isOnlyNodeEnvPattern(node.id)) {
          return;
        }
        context.report({
          node,
          messageId: "noDirectEnvAccess",
          data: { source },
        });
      },
      AssignmentExpression(node: TSESTree.AssignmentExpression) {
        if (node.left.type !== AST_NODE_TYPES.ObjectPattern) {
          return;
        }
        const source = envSourceName(node.right);
        if (source === null || isOnlyNodeEnvPattern(node.left)) {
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
