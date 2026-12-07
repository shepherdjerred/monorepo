import { recommended } from "@shepherdjerred/oxlint-config";

export default recommended({
  extraIgnores: [
    "**/.build/**/*",
    "**/coverage/**/*",
    "ios/**",
    "oxlint.config.ts",
  ],
  rules: {
    "no-console": "off",
  },
});
