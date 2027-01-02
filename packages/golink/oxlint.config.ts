import { recommended } from "@shepherdjerred/oxlint-config";

export default recommended({
  extraIgnores: ["oxlint.config.ts"],
  react: true,
  overrides: [
    {
      files: ["prisma.config.ts"],
      // Prisma loads its config under Node, where `Bun` does not exist.
      rules: { "custom-rules/prefer-bun-apis": "off" },
    },
    {
      files: ["src/**/*.ts"],
      rules: { "custom-rules/prefer-structured-logging": "error" },
    },
  ],
});
