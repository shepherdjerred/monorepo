import { recommended } from "@shepherdjerred/oxlint-config";

export default recommended({
  extraIgnores: ["oxlint.config.ts"],
  react: true,
  overrides: [
    {
      // Prisma loads its config under Node, where `Bun` does not exist.
      files: ["prisma.config.ts"],
      rules: { "custom-rules/prefer-bun-apis": "off" },
    },
  ],
});
