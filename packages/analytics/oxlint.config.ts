import { recommended } from "@shepherdjerred/oxlint-config";

export default recommended({
  react: true,
  extraIgnores: ["generated/**", "dist/**", "architecture-fixtures/**"],
  overrides: [
    {
      // Prisma and Vite load their configs under Node, where `Bun` does not exist.
      files: ["prisma.config.ts", "vite.config.ts"],
      rules: { "custom-rules/prefer-bun-apis": "off" },
    },
  ],
});
