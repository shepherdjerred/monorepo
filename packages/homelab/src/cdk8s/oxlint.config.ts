import {
  recommended,
  restrictedNodeImportPaths,
} from "@shepherdjerred/oxlint-config";

export default recommended({
  extraIgnores: ["dist/**", "generated/**", "oxlint.config.ts"],
  rules: {
    "no-console": "off",
  },
  overrides: [
    {
      // cdk8s-plus silently defaults omitted container resources to 1 CPU/512Mi
      // requests; helpers that inject an empty object silently produce BestEffort
      // pods. Force every container to state its resources (or `resources: {}`
      // as a visible BestEffort opt-in).
      files: ["src/**/*.ts"],
      rules: {
        "custom-rules/require-container-resources": "error",
        // Imports of the loose CRD shim are silent strict-typing regressions —
        // route through the strict types in src/cdk8s-types/cfargotunnel.ts.
        // oxlint replaces rule options wholesale: restate the preset's paths.
        "no-restricted-imports": [
          "error",
          {
            paths: [...restrictedNodeImportPaths],
            patterns: [
              {
                group: [
                  "**/generated/imports/networking.cfargotunnel.com*",
                  "@shepherdjerred/homelab/cdk8s/generated/imports/networking.cfargotunnel.com*",
                ],
                message:
                  "Import from @shepherdjerred/homelab/cdk8s/src/cdk8s-types/cfargotunnel.ts instead — it provides strict types that catch CRD field casing typos at compile time.",
              },
            ],
          },
        ],
      },
    },
  ],
});
