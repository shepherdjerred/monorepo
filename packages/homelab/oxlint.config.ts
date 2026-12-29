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
});
