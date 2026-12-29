import { recommended } from "@shepherdjerred/oxlint-config";

export default recommended({
  extraIgnores: [
    "examples/**",
    "dist/**",
    "oxlint.config.ts",
    "vitest.config.mts",
  ],
});
