import type { OxlintOverride } from "oxlint";

/**
 * React and React Hooks rules (native Oxlint `react` plugin).
 */
export function reactOverride(): OxlintOverride {
  return {
    files: ["**/*.tsx", "**/*.jsx"],
    plugins: ["react"],
    rules: {
      "react/jsx-key": "error",
      "react/jsx-no-target-blank": "error",
      "react/jsx-pascal-case": "error",
      "react/no-children-prop": "error",
      "react/no-danger": "warn",
      "react/no-danger-with-children": "error",
      "react/no-direct-mutation-state": "error",
      "react/no-find-dom-node": "error",
      "react/no-is-mounted": "error",
      "react/no-render-return-value": "error",
      "react/no-string-refs": "error",
      "react/no-unescaped-entities": "error",
      "react/no-unknown-property": "error",
      "react/no-unsafe": "error",
      "react/require-render-return": "error",
      "react/void-dom-elements-no-children": "error",
      "react/react-in-jsx-scope": "off",
      "react/rules-of-hooks": "error",
      "react/exhaustive-deps": "error",
    },
  };
}
