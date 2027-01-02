import { recommended } from "@shepherdjerred/oxlint-config";

export default recommended({
  extraIgnores: ["oxlint.config.ts"],
  rules: {
    "no-console": "off",
  },
});
