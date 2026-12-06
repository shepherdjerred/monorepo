import { recommended } from "@shepherdjerred/oxlint-config";

export default recommended({
  extraIgnores: ["oxlint.config.ts"],
  overrides: [
    {
      files: ["src/index.ts"],
      rules: {
        "custom-rules/no-re-exports": "off",
      },
    },
    {
      // This public package emits Node ESM. Source imports deliberately spell
      // their emitted .js filenames, including internal parent paths.
      files: ["src/**/*.ts", "test/**/*.ts"],
      rules: {
        "custom-rules/no-parent-imports": "off",
        "custom-rules/require-ts-extensions": "off",
      },
    },
  ],
});
