import { recommended } from "@shepherdjerred/oxlint-config";

export default recommended({
  extraIgnores: ["oxlint.config.ts"],
  rules: {
    "custom-rules/no-parent-imports": "off",
  },
});
