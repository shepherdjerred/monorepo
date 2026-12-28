import {
  AST_NODE_TYPES,
  ESLintUtils,
  type TSESLint,
  type TSESTree,
} from "@typescript-eslint/utils";
import {
  collectReactBindings,
  reactExportOf,
  type ReactBindings,
} from "./react-imports.js";

const createRule = ESLintUtils.RuleCreator(
  (name) =>
    `https://github.com/shepherdjerred/monorepo/tree/main/packages/oxlint-config/src/rules/${name}.ts`,
);

type MessageIds = "setStateInRender" | "scheduleInRender";

type FunctionNode =
  | TSESTree.ArrowFunctionExpression
  | TSESTree.FunctionDeclaration
  | TSESTree.FunctionExpression;

/** Hooks whose second tuple element queues a state update. */
const STATE_HOOKS = new Set(["useState", "useReducer"]);

const COMPONENT_WRAPPERS = new Set(["memo", "forwardRef"]);

/**
 * Hooks that call one of their arguments while rendering, by argument
 * position. Every other callback runs later, or not at all.
 */
const RENDER_CALLBACK_POSITION = new Map([
  ["useMemo", 0],
  ["useState", 0],
  ["useReducer", 2],
]);

const SCHEDULERS = new Set([
  "queueMicrotask",
  "setTimeout",
  "setInterval",
  "requestAnimationFrame",
  "requestIdleCallback",
]);

const GLOBAL_OBJECTS = new Set(["window", "globalThis"]);

/** A component is PascalCase and a hook is `use` plus a capital or a digit. */
const RENDER_FUNCTION_NAME = /^(?:[A-Z]|use[A-Z0-9])/u;

function enclosingFunction(node: TSESTree.Node): FunctionNode | undefined {
  let current = node.parent;
  // The program is the root: its parent is null at runtime.
  while (current !== undefined && current.type !== AST_NODE_TYPES.Program) {
    if (
      current.type === AST_NODE_TYPES.ArrowFunctionExpression ||
      current.type === AST_NODE_TYPES.FunctionDeclaration ||
      current.type === AST_NODE_TYPES.FunctionExpression
    ) {
      return current;
    }
    current = current.parent;
  }
  return undefined;
}

function functionName(node: FunctionNode): string | undefined {
  if (node.id !== null) {
    return node.id.name;
  }
  return node.parent.type === AST_NODE_TYPES.VariableDeclarator &&
    node.parent.id.type === AST_NODE_TYPES.Identifier
    ? node.parent.id.name
    : undefined;
}

/** Whether a function is a component or a hook, so its body is a render. */
function isRenderFunction(node: FunctionNode, react: ReactBindings): boolean {
  const { parent } = node;
  if (
    parent.type === AST_NODE_TYPES.CallExpression &&
    parent.arguments[0] === node &&
    COMPONENT_WRAPPERS.has(reactExportOf(parent.callee, react) ?? "")
  ) {
    return true;
  }
  return RENDER_FUNCTION_NAME.test(functionName(node) ?? "");
}

/**
 * Whether the function around a nested function calls it on the spot: an
 * immediately invoked function, a `useMemo` body or a state initialiser.
 */
function runsWhereItIsWritten(
  node: FunctionNode,
  react: ReactBindings,
): boolean {
  const { parent } = node;
  if (
    parent.type !== AST_NODE_TYPES.CallExpression ||
    node.async ||
    node.generator
  ) {
    return false;
  }
  if (parent.callee === node) {
    return true;
  }
  const position = RENDER_CALLBACK_POSITION.get(
    reactExportOf(parent.callee, react) ?? "",
  );
  return position !== undefined && parent.arguments[position] === node;
}

function runsDuringRender(node: TSESTree.Node, react: ReactBindings): boolean {
  let current = enclosingFunction(node);
  while (current !== undefined && runsWhereItIsWritten(current, react)) {
    current = enclosingFunction(current);
  }
  return current !== undefined && isRenderFunction(current, react);
}

/** Whether a name is the platform's global, not a local or an import. */
function isGlobal(
  identifier: TSESTree.Identifier,
  sourceCode: Readonly<TSESLint.SourceCode>,
): boolean {
  let scope: TSESLint.Scope.Scope | null = sourceCode.getScope(identifier);
  while (scope !== null) {
    const variable = scope.set.get(identifier.name);
    if (variable !== undefined && variable.defs.length > 0) {
      return false;
    }
    scope = scope.upper;
  }
  return true;
}

/** The scheduler a callee names, bare or on `window` or `globalThis`. */
function schedulerOf(
  callee: TSESTree.Expression,
  sourceCode: Readonly<TSESLint.SourceCode>,
): string | undefined {
  let name: string;
  let root: TSESTree.Identifier;
  if (callee.type === AST_NODE_TYPES.Identifier) {
    name = callee.name;
    root = callee;
  } else if (
    callee.type === AST_NODE_TYPES.MemberExpression &&
    !callee.computed &&
    callee.property.type === AST_NODE_TYPES.Identifier &&
    callee.object.type === AST_NODE_TYPES.Identifier &&
    GLOBAL_OBJECTS.has(callee.object.name)
  ) {
    name = callee.property.name;
    root = callee.object;
  } else {
    return undefined;
  }
  return SCHEDULERS.has(name) && isGlobal(root, sourceCode) ? name : undefined;
}

export const noRenderPhaseUpdates = createRule<[], MessageIds>({
  name: "no-render-phase-updates",
  meta: {
    type: "problem",
    docs: {
      description:
        "Count state updates and scheduled work in the render of a component or hook, conditional or not. Unlike react/set-state-in-render, this includes React's documented form that compares a previous value kept in state. See https://react.dev/reference/rules/components-and-hooks-must-be-pure",
    },
    messages: {
      setStateInRender:
        "`{{setter}}` updates state during render. Prefer, in order: (1) derive the value during render, (2) update state in the event handler that causes the change, (3) reset state with a `key`. See https://react.dev/learn/you-might-not-need-an-effect",
      scheduleInRender:
        "`{{scheduler}}` schedules work during render, which can run more than once or be thrown away. Schedule it from an event handler or an effect. See https://react.dev/reference/rules/components-and-hooks-must-be-pure",
    },
    schema: [],
    defaultOptions: [],
  },
  create(context) {
    const { sourceCode } = context;
    const react = collectReactBindings(sourceCode.ast);
    return {
      VariableDeclarator(node: TSESTree.VariableDeclarator) {
        if (
          node.id.type !== AST_NODE_TYPES.ArrayPattern ||
          node.init?.type !== AST_NODE_TYPES.CallExpression ||
          !STATE_HOOKS.has(reactExportOf(node.init.callee, react) ?? "")
        ) {
          return;
        }
        // By position, so the setter's name does not matter.
        const setter = node.id.elements[1];
        const variable = sourceCode
          .getDeclaredVariables(node)
          .find(({ identifiers }) =>
            identifiers.some((identifier) => identifier === setter),
          );
        for (const { identifier } of variable?.references ?? []) {
          const { parent } = identifier;
          if (
            parent.type === AST_NODE_TYPES.CallExpression &&
            parent.callee === identifier &&
            runsDuringRender(parent, react)
          ) {
            context.report({
              node: parent,
              messageId: "setStateInRender",
              data: { setter: identifier.name },
            });
          }
        }
      },
      CallExpression(node: TSESTree.CallExpression) {
        const scheduler = schedulerOf(node.callee, sourceCode);
        if (scheduler !== undefined && runsDuringRender(node, react)) {
          context.report({
            node,
            messageId: "scheduleInRender",
            data: { scheduler },
          });
        }
      },
    };
  },
});
