import { recommended } from "@shepherdjerred/eslint-config";

export default [
  ...recommended({
    tsconfigRootDir: import.meta.dirname,
    react: true,
    ignores: ["generated/**", "dist/**"],
  }),
  {
    // Prisma loads its config under Node, where `Bun` does not exist.
    files: ["prisma.config.ts"],
    rules: { "custom-rules/prefer-bun-apis": "off" },
  },
  {
    // TanStack Router declaration merging requires `interface Register`.
    files: ["src/client/routes.tsx"],
    rules: { "@typescript-eslint/consistent-type-definitions": "off" },
  },
];
