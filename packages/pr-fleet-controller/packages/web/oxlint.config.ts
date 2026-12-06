import { recommended } from "@shepherdjerred/oxlint-config";

export default recommended({
  react: true,
  extraIgnores: ["oxlint.config.ts", "vite.config.ts"],
  rules: {
    "no-console": "off",
  },
});
