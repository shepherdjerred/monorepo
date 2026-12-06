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
      files: ["src/index.ts"],
      rules: {
        "custom-rules/no-re-exports": "off",
      },
    },
    {
      files: ["src/type-converter.ts", "src/yaml-comments.ts"],
      rules: {
        "max-lines": ["error", { max: 600 }],
      },
    },
  ],
});
