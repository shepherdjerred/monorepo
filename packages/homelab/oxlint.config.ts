import { recommended } from "@shepherdjerred/oxlint-config";

export default recommended({
  extraIgnores: [
    "src/talos/update-image-id.ts",
    "oxlint.config.ts",
    // Nested workspaces that own their own oxlint.config.ts and lint themselves.
    "src/cdk8s/**",
    "src/helm-types/**",
  ],
  rules: {
    "no-console": "off",
  },
  overrides: [
    {
      // Counted temporary override for scripts/argocd/argocd.ts (80 diagnostics
      // across 15 rules; down from 86 across 21 rules after fixing 6 single-instance
      // rules in AI-1832). Tracked for removal when argocd.ts is split in AI-1712 / A6.
      files: ["scripts/argocd/argocd.ts"],
      rules: {
        complexity: "off",
        "custom-rules/no-parent-imports": "off",
        "custom-rules/no-relative-packages": "off",
        "custom-rules/no-type-guards": "off",
        "custom-rules/prefer-zod-validation": "off",
        "max-depth": "off",
        "max-lines": "off",
        "max-params": "off",
        "no-shadow": "off",
        "sonarjs/cognitive-complexity": "off",
        "typescript/no-deprecated": "off",
        "typescript/no-unnecessary-condition": "off",
        "typescript/switch-exhaustiveness-check": "off",
        "unicorn-extra/prefer-simple-condition-first": "off",
        "unicorn/no-await-expression-member": "off",
      },
    },
  ],
});
