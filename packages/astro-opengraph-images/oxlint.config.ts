import { recommended } from "@shepherdjerred/oxlint-config";

export default recommended({
  extraIgnores: [
    "examples/**",
    "dist/**",
    "oxlint.config.ts",
    "vitest.config.mts",
  ],
  overrides: [
    {
      files: ["src/index.ts"],
      rules: {
        "custom-rules/no-re-exports": "off",
        "unicorn/prefer-export-from": "off",
      },
    },
  ],
});
