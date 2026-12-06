import { recommended } from "./dist/index.js";

export default recommended({
  extraIgnores: ["dist/**/*"],
  overrides: [
    // Package compiles with `tsc --outDir ./dist` for Node.js (oxlint runs under Node).
    {
      files: ["src/**/*.ts", "oxlint.config.ts"],
      rules: {
        "custom-rules/require-ts-extensions": "off",
        "custom-rules/prefer-bun-apis": "off",
        "no-restricted-imports": "off",
      },
    },
    // Library entrypoints intentionally re-export rules and config helpers.
    {
      files: ["src/index.ts", "src/rules/index.ts", "src/rules/plugin.ts"],
      rules: {
        "custom-rules/no-re-exports": "off",
        "unicorn/prefer-export-from": "off",
      },
    },
    // Astro config casts plugin config arrays to TSESLint types.
    {
      files: ["src/astro.ts"],
      rules: {
        "custom-rules/no-type-assertions": "off",
        "typescript/no-unnecessary-condition": "off",
      },
    },
    // AST rule implementations & standalone TS checker work with ESTree / TS AST nodes.
    {
      files: [
        "src/rules/*.ts",
        "src/plugins/*.ts",
        "src/zod-types.ts",
        "src/oxlint-run.ts",
      ],
      rules: {
        "custom-rules/no-type-assertions": "off",
        "custom-rules/prefer-zod-validation": "off",
        "sonarjs/cognitive-complexity": "off",
        complexity: "off",
        "max-depth": "off",
        "max-params": "off",
        "max-lines-per-function": "off",
        "unicorn/consistent-function-scoping": "off",
        "unicorn/import-style": "off",
        "typescript/no-unsafe-enum-comparison": "off",
        "typescript/no-deprecated": "off",
        "typescript/switch-exhaustiveness-check": "off",
        "typescript/strict-boolean-expressions": "off",
        "typescript/no-unnecessary-condition": "off",
      },
    },
  ],
});
