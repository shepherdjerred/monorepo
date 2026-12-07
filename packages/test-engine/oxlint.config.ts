import { recommended } from "@shepherdjerred/oxlint-config";

export default recommended({
  react: true,
  extraIgnores: ["generated/**", "dist/**", "coverage/**", "oxlint.config.ts"],
  overrides: [
    {
      // Prisma and Vite configs may also load under Node.
      files: ["prisma.config.ts", "vite.config.ts"],
      rules: { "custom-rules/prefer-bun-apis": "off" },
    },
    {
      // TanStack Router declaration merging requires `interface Register`.
      files: ["src/client/routes.tsx"],
      rules: { "@typescript-eslint/consistent-type-definitions": "off" },
    },
  ],
});
