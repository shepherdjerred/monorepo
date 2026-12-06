import { recommended } from "@shepherdjerred/eslint-config";

export default [
  ...recommended({
    tsconfigRootDir: import.meta.dirname,
    react: true,
    ignores: ["generated/**", "dist/**", "architecture-fixtures/**"],
  }),
  {
    // Prisma and Vite load their configs under Node, where `Bun` does not exist.
    files: ["prisma.config.ts", "vite.config.ts"],
    rules: { "custom-rules/prefer-bun-apis": "off" },
  },
];
