import type { DummyRuleMap, OxlintOverride } from "oxlint";

/**
 * React, React Hooks, and React 19 Compiler / correctness rules
 * (native Oxlint `react` plugin).
 */
export const reactRules: DummyRuleMap = {
  "react/button-has-type": "error",
  "react/exhaustive-deps": "error",
  "react/iframe-missing-sandbox": "error",
  "react/immutability": "error",
  "react/jsx-key": "error",
  "react/jsx-no-duplicate-props": "error",
  "react/jsx-no-script-url": "error",
  "react/jsx-no-target-blank": "error",
  "react/jsx-pascal-case": "error",
  "react/jsx-props-no-spread-multi": "error",
  "react/no-array-index-key": "error",
  "react/no-children-prop": "error",
  "react/no-danger": "error",
  "react/no-danger-with-children": "error",
  "react/no-deriving-state-in-effects": "error",
  "react/no-direct-mutation-state": "error",
  "react/no-find-dom-node": "error",
  "react/no-is-mounted": "error",
  "react/no-render-return-value": "error",
  "react/no-string-refs": "error",
  "react/no-unescaped-entities": "error",
  "react/no-unknown-property": "error",
  "react/no-unsafe": "error",
  "react/no-unstable-nested-components": "error",
  "react/purity": "error",
  "react/react-in-jsx-scope": "off",
  "react/require-render-return": "error",
  "react/rules-of-hooks": "error",
  "react/set-state-in-effect": "error",
  "react/set-state-in-render": "error",
  "react/static-components": "error",
  "react/void-dom-elements-no-children": "error",
};

/**
 * React and React Hooks rules (native Oxlint `react` plugin).
 */
export function reactOverride(): OxlintOverride {
  return {
    files: ["**/*.tsx", "**/*.jsx"],
    plugins: ["react"],
    rules: reactRules,
  };
}
