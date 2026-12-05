import { recommended } from "@shepherdjerred/eslint-config";

export default [
  ...recommended({
    tsconfigRootDir: import.meta.dirname,
    react: true,
    ignores: ["generated/**", "dist/**", "eslint.config.ts"],
  }),
  {
    files: ["prisma.config.ts"],
    // Tool subprocesses load prisma.config.ts under Node.
    rules: { "custom-rules/prefer-bun-apis": "off" },
  },
  {
    files: ["src/testing/postgres.ts"],
    rules: {
      "import/no-relative-packages": "off",
      "custom-rules/no-parent-imports": "off",
    },
  },
];
