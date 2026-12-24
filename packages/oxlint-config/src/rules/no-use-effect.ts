import {
  AST_NODE_TYPES,
  ESLintUtils,
  type TSESTree,
} from "@typescript-eslint/utils";

const createRule = ESLintUtils.RuleCreator(
  (name) =>
    `https://github.com/shepherdjerred/monorepo/tree/main/packages/oxlint-config/src/rules/${name}.ts`,
);

type MessageIds =
  | "useEffectWithDeps"
  | "useEffectWithoutDeps"
  | "useEffectOnMount"
  | "useEffectTransformData"
  | "useEffectEventHandler"
  | "useEffectStateSync";

/** React's effect hooks; each runs after render and can be avoided the same way. */
const EFFECT_HOOKS = new Set([
  "useEffect",
  "useLayoutEffect",
  "useInsertionEffect",
]);

const ALTERNATIVES =
  "Prefer, in order: (1) derive the value during render, (2) do the work in the event handler that causes it, (3) reset state with a `key`, (4) subscribe to an external store with useSyncExternalStore; only then use an effect. See https://react.dev/learn/you-might-not-need-an-effect";

/** The local names an effect hook is reachable through in one file. */
type EffectBindings = {
  /** `import { useEffect } from "react"`, including aliased imports. */
  hooks: Map<string, string>;
  /** `import React from "react"` and `import * as React from "react"`. */
  namespaces: Set<string>;
};

function importedName(specifier: TSESTree.ImportSpecifier): string {
  return specifier.imported.type === AST_NODE_TYPES.Identifier
    ? specifier.imported.name
    : specifier.imported.value;
}

function addSpecifier(
  bindings: EffectBindings,
  specifier: TSESTree.ImportClause,
): void {
  if (specifier.type !== AST_NODE_TYPES.ImportSpecifier) {
    bindings.namespaces.add(specifier.local.name);
    return;
  }
  const name = importedName(specifier);
  if (EFFECT_HOOKS.has(name) && specifier.importKind !== "type") {
    bindings.hooks.set(specifier.local.name, name);
  }
}

function collectEffectBindings(program: TSESTree.Program): EffectBindings {
  const bindings: EffectBindings = { hooks: new Map(), namespaces: new Set() };
  for (const statement of program.body) {
    if (
      statement.type === AST_NODE_TYPES.ImportDeclaration &&
      statement.source.value === "react" &&
      statement.importKind !== "type"
    ) {
      statement.specifiers.forEach((specifier) => {
        addSpecifier(bindings, specifier);
      });
    }
  }
  return bindings;
}

/** The effect hook a call invokes, or undefined when it is not one. */
function effectHookOf(
  callee: TSESTree.Expression,
  bindings: EffectBindings,
): string | undefined {
  if (callee.type === AST_NODE_TYPES.Identifier) {
    return bindings.hooks.get(callee.name);
  }
  if (
    callee.type === AST_NODE_TYPES.MemberExpression &&
    !callee.computed &&
    callee.object.type === AST_NODE_TYPES.Identifier &&
    bindings.namespaces.has(callee.object.name) &&
    callee.property.type === AST_NODE_TYPES.Identifier &&
    EFFECT_HOOKS.has(callee.property.name)
  ) {
    return callee.property.name;
  }
  return undefined;
}

function includesAny(text: string, needles: readonly string[]): boolean {
  return needles.some((needle) => text.includes(needle));
}

/** Which advice fits an effect with a non-empty dependency list. */
function adviceForDeps(effectCode: string): MessageIds {
  if (
    includesAny(effectCode, [
      "setstate",
      "setvisible",
      "setfilter",
      "setdata",
      "filter",
      "map",
    ])
  ) {
    return "useEffectTransformData";
  }
  if (
    includesAny(effectCode, [
      "post(",
      "fetch(",
      "addeventlistener",
      "subscribe",
    ])
  ) {
    return "useEffectEventHandler";
  }
  if (includesAny(effectCode, ["setcomment", "reset"])) {
    return "useEffectStateSync";
  }
  return "useEffectWithDeps";
}

export const noUseEffect = createRule<[], MessageIds>({
  name: "no-use-effect",
  meta: {
    type: "problem",
    docs: {
      description:
        "Count React effects (useEffect, useLayoutEffect, useInsertionEffect imported from react). Most effects can be replaced by deriving values during render, event handlers, a `key` reset or useSyncExternalStore. See https://react.dev/learn/you-might-not-need-an-effect",
    },
    messages: {
      useEffectWithDeps: `{{hook}} re-runs whenever a dependency changes. ${ALTERNATIVES}`,
      useEffectWithoutDeps: `{{hook}} without a dependency array runs after every render, which is likely a bug. ${ALTERNATIVES}`,
      useEffectOnMount: `{{hook}} with an empty dependency array runs once after mount. If this is app initialization, run it at module level or in the code that creates the component. ${ALTERNATIVES}`,
      useEffectTransformData: `{{hook}} appears to transform data into state; calculate it during render instead, e.g. \`const visible = items.filter(...)\`. ${ALTERNATIVES}`,
      useEffectEventHandler: `{{hook}} appears to run event-specific logic; move it to the event handler that triggers it. ${ALTERNATIVES}`,
      useEffectStateSync: `{{hook}} appears to reset state when a prop changes; pass the prop as a \`key\` or derive the value during render. ${ALTERNATIVES}`,
    },
    schema: [],
  },
  defaultOptions: [],
  create(context) {
    const bindings = collectEffectBindings(context.sourceCode.ast);
    return {
      CallExpression(node: TSESTree.CallExpression) {
        const hook = effectHookOf(node.callee, bindings);
        if (hook === undefined) {
          return;
        }
        const [effectArg, depsArg] = node.arguments;
        let messageId: MessageIds;
        if (depsArg === undefined) {
          messageId = "useEffectWithoutDeps";
        } else if (
          depsArg.type === AST_NODE_TYPES.ArrayExpression &&
          depsArg.elements.length === 0
        ) {
          messageId = "useEffectOnMount";
        } else {
          messageId =
            effectArg === undefined
              ? "useEffectWithDeps"
              : adviceForDeps(
                  context.sourceCode.getText(effectArg).toLowerCase(),
                );
        }
        context.report({ node, messageId, data: { hook } });
      },
    };
  },
});
