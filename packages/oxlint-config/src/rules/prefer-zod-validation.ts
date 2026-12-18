/**
 * ESLint rule: prefer-zod-validation
 *
 * Flags hand-rolled validation chains inside one condition and asks for a Zod
 * schema instead. Checks are counted per value: a chain is reported only when
 * one value (grouped by its root identifier) receives `minChecks` or more
 * `typeof`, `instanceof`, or `in` checks joined by `&&` or `||`. Unrelated checks
 * elsewhere in the file, in other functions, or on other values never add up.
 *
 * Options:
 * - minChecks: checks on one value in one condition that trigger a report (default: 3)
 *
 * Example with options:
 * "custom-rules/prefer-zod-validation": ["error", { "minChecks": 4 }]
 */

import {
  AST_NODE_TYPES,
  ESLintUtils,
  type TSESTree,
} from "@typescript-eslint/utils";

type Options = [{ minChecks?: number }?];
type MessageIds = "complexTypeChecking" | "objectTypeCheck";

const DEFAULT_MIN_CHECKS = 3;

const createRule = ESLintUtils.RuleCreator(
  (name) =>
    `https://github.com/shepherdjerred/monorepo/tree/main/packages/oxlint-config/src/rules/${name}.ts`,
);

/**
 * The value a type check inspects: the `typeof` operand, the left side of
 * `instanceof`, or the right side of `in`. Returns null for any other node.
 */
function getTypeCheckSubject(node: TSESTree.Node): TSESTree.Node | null {
  if (node.type !== AST_NODE_TYPES.BinaryExpression) {
    return null;
  }
  if (node.operator === "instanceof") {
    return node.left;
  }
  if (node.operator === "in") {
    return node.right;
  }
  if (
    (node.operator === "===" || node.operator === "!==") &&
    node.left.type === AST_NODE_TYPES.UnaryExpression &&
    node.left.operator === "typeof"
  ) {
    return node.left.argument;
  }
  return null;
}

function isStaticMemberAccess(node: TSESTree.MemberExpression): boolean {
  if (!node.computed) {
    return true;
  }
  return (
    node.property.type === AST_NODE_TYPES.Literal &&
    (typeof node.property.value === "string" ||
      typeof node.property.value === "number")
  );
}

/**
 * The identifier a subject is rooted at (`v` for `v`, `v.a.b`, `v?.a`, `v!.a`,
 * `v["a"]`). Call results, `this`, and dynamic computed keys have no root.
 */
function getRootName(subject: TSESTree.Node): string | null {
  let current = subject;
  for (;;) {
    switch (current.type) {
      case AST_NODE_TYPES.Identifier: {
        return current.name;
      }
      case AST_NODE_TYPES.ChainExpression:
      case AST_NODE_TYPES.TSNonNullExpression: {
        current = current.expression;
        break;
      }
      case AST_NODE_TYPES.MemberExpression: {
        if (!isStaticMemberAccess(current)) {
          return null;
        }
        current = current.object;
        break;
      }
      default: {
        return null;
      }
    }
  }
}

/**
 * Collects the operands of a logical chain, following `&&` and `||` only.
 * `??` and every other expression end the walk, so function bodies and nested
 * conditions are never visited.
 */
function collectChainOperands(
  node: TSESTree.Node,
  operands: TSESTree.Node[],
): void {
  if (
    node.type === AST_NODE_TYPES.LogicalExpression &&
    (node.operator === "&&" || node.operator === "||")
  ) {
    collectChainOperands(node.left, operands);
    collectChainOperands(node.right, operands);
    return;
  }
  operands.push(node);
}

/** The root with the most type checks in a chain, or null when none has any. */
function findMostCheckedRoot(
  operands: TSESTree.Node[],
): { name: string; count: number } | null {
  const counts = new Map<string, number>();
  for (const operand of operands) {
    const subject = getTypeCheckSubject(operand);
    const name = subject === null ? null : getRootName(subject);
    if (name !== null) {
      counts.set(name, (counts.get(name) ?? 0) + 1);
    }
  }
  let best: { name: string; count: number } | null = null;
  for (const [name, count] of counts) {
    if (best === null || count > best.count) {
      best = { name, count };
    }
  }
  return best;
}

function isTypeofObjectCheck(term: TSESTree.Node): string | null {
  if (
    term.type === AST_NODE_TYPES.BinaryExpression &&
    (term.operator === "===" || term.operator === "!==") &&
    term.left.type === AST_NODE_TYPES.UnaryExpression &&
    term.left.operator === "typeof" &&
    term.left.argument.type === AST_NODE_TYPES.Identifier &&
    term.right.type === AST_NODE_TYPES.Literal &&
    term.right.value === "object"
  ) {
    return term.left.argument.name;
  }
  return null;
}

function isInCheck(term: TSESTree.Node): string | null {
  if (
    term.type === AST_NODE_TYPES.BinaryExpression &&
    term.operator === "in" &&
    term.right.type === AST_NODE_TYPES.Identifier
  ) {
    return term.right.name;
  }
  return null;
}

/**
 * Object shape check: `typeof X === "object"` and `"k" in X` on the same bare
 * identifier inside one `&&` chain.
 */
function hasObjectShapeCheck(node: TSESTree.LogicalExpression): boolean {
  if (node.operator !== "&&") {
    return false;
  }
  const terms: TSESTree.Node[] = [];
  collectAndTerms(node, terms);
  const typeofObjectVars = new Set<string>();
  const inCheckVars = new Set<string>();
  for (const term of terms) {
    const objectName = isTypeofObjectCheck(term);
    if (objectName !== null) {
      typeofObjectVars.add(objectName);
    }
    const inName = isInCheck(term);
    if (inName !== null) {
      inCheckVars.add(inName);
    }
  }
  return [...typeofObjectVars].some((name) => inCheckVars.has(name));
}

function collectAndTerms(node: TSESTree.Node, terms: TSESTree.Node[]): void {
  if (
    node.type === AST_NODE_TYPES.LogicalExpression &&
    node.operator === "&&"
  ) {
    collectAndTerms(node.left, terms);
    collectAndTerms(node.right, terms);
    return;
  }
  terms.push(node);
}

export const preferZodValidation = createRule<Options, MessageIds>({
  name: "prefer-zod-validation",
  meta: {
    type: "suggestion",
    docs: {
      description:
        "Flag hand-rolled validation chains: several typeof/instanceof/'in' checks on one value inside one condition. Use a Zod schema and parse the value once instead.",
    },
    messages: {
      complexTypeChecking:
        "{{count}} type checks on `{{name}}` in one condition. Define a Zod schema for it and parse once.",
      objectTypeCheck:
        "Object shape checking with typeof/in operator chains should use Zod validation instead. Define a schema and use schema.safeParse(value) for runtime-validated types.",
    },
    schema: [
      {
        type: "object",
        properties: {
          minChecks: {
            type: "integer",
            minimum: 2,
            description:
              "Type checks on one value in one condition that trigger a report.",
          },
        },
        additionalProperties: false,
      },
    ],
  },
  defaultOptions: [{ minChecks: DEFAULT_MIN_CHECKS }],
  create(context, [options]) {
    const minChecks = options?.minChecks ?? DEFAULT_MIN_CHECKS;

    return {
      LogicalExpression(node) {
        // Only the outermost logical expression of a condition is a chain.
        if (node.parent.type === AST_NODE_TYPES.LogicalExpression) {
          return;
        }

        if (hasObjectShapeCheck(node)) {
          context.report({ node, messageId: "objectTypeCheck" });
          return;
        }

        const operands: TSESTree.Node[] = [];
        collectChainOperands(node, operands);
        const root = findMostCheckedRoot(operands);
        if (root !== null && root.count >= minChecks) {
          context.report({
            node,
            messageId: "complexTypeChecking",
            data: { count: root.count.toString(), name: root.name },
          });
        }
      },
    };
  },
});
