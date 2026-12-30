import {
  AST_NODE_TYPES,
  ESLintUtils,
  type TSESTree,
} from "@typescript-eslint/utils";

const createRule = ESLintUtils.RuleCreator(
  (name) =>
    `https://github.com/shepherdjerred/monorepo/tree/main/packages/oxlint-config/src/rules/${name}.ts`,
);

const SHELL_BINARIES = new Set([
  "sh",
  "bash",
  "/bin/sh",
  "/bin/bash",
  "/usr/bin/sh",
  "/usr/bin/bash",
]);
const UNSAFE_RAW_SQL_METHODS = new Set([
  "$queryRawUnsafe",
  "$executeRawUnsafe",
]);
const UNSAFE_HTML_PROPERTIES = new Set(["innerHTML", "outerHTML"]);
const DOMAIN_PATH_RE = /(?:^|[/\\])domain[/\\].*\.[cm]?tsx?$/u;
const TEST_OR_FIXTURE_PATH_RE =
  /\.(?:test|spec|test-fixtures)\.[cm]?[jt]sx?$|(?:^|[/\\])(?:test|tests|testing|integration|__tests__|__fixtures__)[/\\]|[/\\]test-database\.[cm]?[jt]s$/u;

const strLit = (node: TSESTree.Node | null): string | null =>
  node?.type === AST_NODE_TYPES.Literal && typeof node.value === "string"
    ? node.value
    : null;

const propName = (member: TSESTree.MemberExpression): string | null =>
  !member.computed && member.property.type === AST_NODE_TYPES.Identifier
    ? member.property.name
    : member.computed
      ? strLit(member.property)
      : null;

const isGlobalIdent = (node: TSESTree.Node, name: string): boolean =>
  (node.type === AST_NODE_TYPES.Identifier && node.name === name) ||
  (node.type === AST_NODE_TYPES.MemberExpression &&
    node.object.type === AST_NODE_TYPES.Identifier &&
    node.object.name === "globalThis" &&
    propName(node) === name);

const isInterpolated = (node: TSESTree.Node): boolean =>
  (node.type === AST_NODE_TYPES.TemplateLiteral &&
    node.expressions.length > 0) ||
  (node.type === AST_NODE_TYPES.TaggedTemplateExpression &&
    node.quasi.expressions.length > 0) ||
  (node.type === AST_NODE_TYPES.BinaryExpression && node.operator === "+");

const isK8sProbeCommand = (node: TSESTree.ArrayExpression): boolean =>
  node.parent.type === AST_NODE_TYPES.CallExpression &&
  node.parent.callee.type === AST_NODE_TYPES.MemberExpression &&
  node.parent.callee.object.type === AST_NODE_TYPES.Identifier &&
  node.parent.callee.object.name === "Probe" &&
  propName(node.parent.callee) === "fromCommand";

export const noUnsafeSecurityPatterns = createRule({
  name: "no-unsafe-security-patterns",
  meta: {
    type: "problem",
    docs: {
      description:
        "Disallow execSync(), interpolated shell -c commands, mode: 0o777, unsafe raw Prisma SQL, and .innerHTML/.outerHTML assignments in non-test code.",
    },
    messages: {
      noExecSync:
        "Do not call execSync() — it invokes a shell and blocks the event loop. Use Bun.spawn() or Bun.spawnSync() with an explicit argv array instead.",
      noInterpolatedShellCommand:
        'Do not interpolate expressions into a shell `-c` command string. Pass positional arguments (e.g. ["sh", "-c", \'cmd "$1"\', "_", arg]) or use a direct runtime API instead.',
      noWorldWritableMode:
        "Do not set `mode: 0o777` (world-writable). Use a restrictive mode such as `0o755` or `0o700`.",
      noUnsafeRawSql:
        "Do not call {{method}}() in non-test code. Use tagged-template `$queryRaw` / `$executeRaw` (with `Prisma.raw()` only for validated identifiers).",
      noInnerHtmlAssignment:
        "Do not assign to `.{{property}}`. Use `textContent`, DOM APIs, or `DOMParser` + `replaceChildren()` instead.",
    },
    schema: [],
    defaultOptions: [],
  },
  create(context) {
    if (TEST_OR_FIXTURE_PATH_RE.test(context.filename)) return {};
    return {
      CallExpression(node: TSESTree.CallExpression) {
        const { callee } = node;
        if (
          callee.type === AST_NODE_TYPES.Identifier &&
          callee.name === "execSync"
        ) {
          context.report({ node, messageId: "noExecSync" });
          return;
        }
        if (callee.type !== AST_NODE_TYPES.MemberExpression) return;
        const name = propName(callee);
        if (name === "execSync") {
          context.report({ node, messageId: "noExecSync" });
        } else if (name !== null && UNSAFE_RAW_SQL_METHODS.has(name)) {
          context.report({
            node,
            messageId: "noUnsafeRawSql",
            data: { method: name },
          });
        }
      },
      ArrayExpression(node: TSESTree.ArrayExpression) {
        if (node.elements.length < 3 || isK8sProbeCommand(node)) return;
        const [first = null, second = null, third = null] = node.elements;
        if (
          first === null ||
          second === null ||
          third === null ||
          third.type === AST_NODE_TYPES.SpreadElement
        )
          return;
        const shell = strLit(first);
        if (
          shell !== null &&
          strLit(second) === "-c" &&
          SHELL_BINARIES.has(shell) &&
          isInterpolated(third)
        ) {
          context.report({
            node: third,
            messageId: "noInterpolatedShellCommand",
          });
        }
      },
      Property(node: TSESTree.Property) {
        const isMode =
          (!node.computed &&
            node.key.type === AST_NODE_TYPES.Identifier &&
            node.key.name === "mode") ||
          strLit(node.key) === "mode";
        if (
          isMode &&
          node.value.type === AST_NODE_TYPES.Literal &&
          (node.value.value === 0o777 ||
            node.value.value === "0777" ||
            node.value.value === "777")
        ) {
          context.report({ node, messageId: "noWorldWritableMode" });
        }
      },
      AssignmentExpression(node: TSESTree.AssignmentExpression) {
        if (node.left.type !== AST_NODE_TYPES.MemberExpression) return;
        const name = propName(node.left);
        if (name !== null && UNSAFE_HTML_PROPERTIES.has(name)) {
          context.report({
            node,
            messageId: "noInnerHtmlAssignment",
            data: { property: name },
          });
        }
      },
    };
  },
});

export const noNondeterministicDomain = createRule({
  name: "no-nondeterministic-domain",
  meta: {
    type: "problem",
    docs: {
      description:
        "Disallow zero-arg new Date(), Date.now(), and Math.random() in pure domain files.",
    },
    messages: {
      noCurrentDate:
        "Do not call zero-arg new Date() in pure domain code — inject a Date, timestamp, or clock (new Date(ms) is allowed).",
      noDateNow:
        "Do not call Date.now() in pure domain code — inject a timestamp or clock.",
      noMathRandom:
        "Do not call Math.random() in pure domain code — inject a seeded RNG or random function.",
    },
    schema: [],
    defaultOptions: [],
  },
  create(context) {
    if (
      !DOMAIN_PATH_RE.test(context.filename) ||
      TEST_OR_FIXTURE_PATH_RE.test(context.filename)
    ) {
      return {};
    }
    return {
      NewExpression(node: TSESTree.NewExpression) {
        if (node.arguments.length === 0 && isGlobalIdent(node.callee, "Date")) {
          context.report({ node, messageId: "noCurrentDate" });
        }
      },
      CallExpression(node: TSESTree.CallExpression) {
        const { callee } = node;
        if (node.arguments.length === 0 && isGlobalIdent(callee, "Date")) {
          context.report({ node, messageId: "noCurrentDate" });
          return;
        }
        if (callee.type !== AST_NODE_TYPES.MemberExpression) return;
        const method = propName(callee);
        if (method === "now" && isGlobalIdent(callee.object, "Date")) {
          context.report({ node, messageId: "noDateNow" });
        } else if (
          method === "random" &&
          isGlobalIdent(callee.object, "Math")
        ) {
          context.report({ node, messageId: "noMathRandom" });
        }
      },
    };
  },
});
