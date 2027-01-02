import { recommended } from "./dist/index.js";

export default recommended({
  overrides: [
    // Package compiles with `tsc --outDir ./dist` for Node.js (oxlint runs under Node).
    {
      files: ["src/**/*.ts"],
      rules: {
        "custom-rules/require-ts-extensions": "off",
        "custom-rules/prefer-bun-apis": "off",
        "no-restricted-imports": "off",
      },
    },
    {
      files: ["oxlint.config.ts"],
      rules: {
        "custom-rules/require-ts-extensions": "off",
      },
    },
    // Library entrypoints intentionally re-export rules and config helpers.
    {
      files: ["src/index.ts", "src/rules/plugin.ts"],
      rules: {
        "unicorn/prefer-export-from": "off",
      },
    },
    // AST rule implementations & standalone TS/Astro checkers work with ESTree / TS AST nodes.
    {
      files: [
        "src/rules/*.ts",
        "src/zod-types.ts",
        "src/astro-lint.ts",
        "src/astro-remap.ts",
        "src/astro-shadow.ts",
      ],
      rules: {
        complexity: "off",
      },
    },
    {
      files: [
        "src/rules/*.ts",
        "src/zod-types.ts",
        "src/oxlint-run.ts",
        "src/astro-lint.ts",
        "src/astro-remap.ts",
        "src/astro-shadow.ts",
      ],
      rules: {
        "sonarjs/cognitive-complexity": "off",
      },
    },
    {
      files: ["src/zod-types.ts", "src/astro-lint.ts"],
      rules: {
        "max-depth": "off",
      },
    },
  ],
});
