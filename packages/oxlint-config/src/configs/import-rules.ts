import type { DummyRuleMap } from "oxlint";

/**
 * Native Oxlint `import` plugin rules matching `eslint-plugin-import`
 * recommended + TypeScript policy (closes AI-1384).
 */
export const importRules: DummyRuleMap = {
  "import/export": "error",
  "import/default": "error",
  "import/namespace": "error",
  "import/no-duplicates": "error",
  "import/no-named-as-default": "error",
  "import/no-named-as-default-member": "error",
  "import/no-named-default": "error",
  "import/no-self-import": "error",
  "import/no-empty-named-blocks": "error",
  "import/no-cycle": "error",
  "import/no-mutable-exports": "error",
};
