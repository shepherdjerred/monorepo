import { recommended } from "@shepherdjerred/oxlint-config";

export default recommended({
  overrides: [
    {
      // Augmenting Vitest's ProvidedContext needs interface declaration merging.
      files: ["src/views.ts"],
      rules: { "typescript/consistent-type-definitions": "off" },
    },
  ],
});
