import { recommended } from "@shepherdjerred/oxlint-config";

export default recommended({
  extraIgnores: [
    "src/talos/update-image-id.ts",
    "src/cdk8s/**",
    "src/helm-types/**",
  ],
  rules: {
    "no-console": "off",
  },
});
