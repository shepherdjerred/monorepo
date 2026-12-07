import type { DummyRuleMap, OxlintOverride } from "oxlint";

/**
 * Full 23-rule JSX accessibility set supported natively by Oxlint's Rust
 * `jsx-a11y` plugin (100% parity with retired `eslint-config` on `.tsx`,
 * `.jsx`, and `.astro`).
 */
export const jsxA11yRules: DummyRuleMap = {
  "jsx-a11y/alt-text": "error",
  "jsx-a11y/aria-role": "error",
  "jsx-a11y/aria-props": "error",
  "jsx-a11y/aria-proptypes": "error",
  "jsx-a11y/aria-unsupported-elements": "error",
  "jsx-a11y/anchor-is-valid": "error",
  "jsx-a11y/heading-has-content": "error",
  "jsx-a11y/html-has-lang": "error",
  "jsx-a11y/iframe-has-title": "error",
  "jsx-a11y/img-redundant-alt": "error",
  "jsx-a11y/interactive-supports-focus": "error",
  "jsx-a11y/label-has-associated-control": "error",
  "jsx-a11y/media-has-caption": "warn",
  "jsx-a11y/mouse-events-have-key-events": "error",
  "jsx-a11y/no-access-key": "error",
  "jsx-a11y/no-autofocus": "warn",
  "jsx-a11y/no-distracting-elements": "error",
  "jsx-a11y/no-interactive-element-to-noninteractive-role": "error",
  "jsx-a11y/no-noninteractive-element-interactions": "error",
  "jsx-a11y/no-noninteractive-tabindex": [
    "error",
    { roles: ["tabpanel", "region", "group"] },
  ],
  "jsx-a11y/no-redundant-roles": "error",
  "jsx-a11y/no-static-element-interactions": "error",
  "jsx-a11y/tabindex-no-positive": "error",
};

/**
 * Full 23-rule JSX accessibility set used on `.astro` templates.
 */
export const astroJsxA11yRules: DummyRuleMap = jsxA11yRules;

/**
 * JSX accessibility override for `.tsx` and `.jsx` files.
 */
export function accessibilityOverride(): OxlintOverride {
  return {
    files: ["**/*.tsx", "**/*.jsx"],
    plugins: ["jsx-a11y"],
    rules: jsxA11yRules,
  };
}
