import { recommended } from "@shepherdjerred/oxlint-config";

export default recommended({
  extraIgnores: ["oxlint.config.ts"],
  rules: {
    "no-console": "off",
  },
  overrides: [
    {
      // This public package emits Node ESM, whose relative specifiers must name
      // the emitted .js files rather than the TypeScript source files.
      files: ["src/**/*.ts"],
      rules: {
        "custom-rules/require-ts-extensions": "off",
      },
    },
    {
      // Published npm package targeting Node.js >=24, where Bun.spawn is unavailable.
      files: ["src/chart-fetcher.ts"],
      rules: {
        "no-restricted-imports": "off",
      },
    },
  ],
});
