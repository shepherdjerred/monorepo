import { recommended } from "@shepherdjerred/eslint-config";

const config = [
  ...recommended({ tsconfigRootDir: import.meta.dirname }),
  {
    // Augmenting Vitest's ProvidedContext needs interface declaration merging.
    files: ["src/views.ts"],
    rules: { "@typescript-eslint/consistent-type-definitions": "off" },
  },
];
export default config;
