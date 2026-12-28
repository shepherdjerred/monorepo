import {
  AST_NODE_TYPES,
  ESLintUtils,
  type TSESTree,
} from "@typescript-eslint/utils";
import { collectReactBindings, reactExportOf } from "./react-imports.js";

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
    defaultOptions: [],
  },
  create(context) {
    const bindings = collectReactBindings(context.sourceCode.ast);
    return {
      CallExpression(node: TSESTree.CallExpression) {
        const hook = reactExportOf(node.callee, bindings);
        if (hook === undefined || !EFFECT_HOOKS.has(hook)) {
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
