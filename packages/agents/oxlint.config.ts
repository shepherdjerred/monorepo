import { recommended } from "@shepherdjerred/oxlint-config";

export default recommended({
  react: true,
  extraIgnores: ["generated/**", "dist/**", "oxlint.config.ts"],
  overrides: [
    {
      // Prisma loads its config under Node, where `Bun` does not exist.
      files: ["prisma.config.ts"],
      rules: { "custom-rules/prefer-bun-apis": "off" },
    },
    {
      // Public contract and package entry barrels intentionally re-export
      // canonical schemas from `@shepherdjerred/agent-identity` and internal layers.
      files: [
        "src/shared/contract.ts",
        "src/router.ts",
        "src/server.ts",
        "src/client/format.ts",
        "src/client/ui.tsx",
      ],
      rules: { "custom-rules/no-re-exports": "off" },
    },
  ],
});
