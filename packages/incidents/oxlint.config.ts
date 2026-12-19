import { recommended } from "@shepherdjerred/oxlint-config";

export default recommended({
  react: true,
  extraIgnores: [
    "architecture-fixtures/**",
    "generated/**",
    "dist/**",
    "oxlint.config.ts",
  ],
  overrides: [
    {
      files: ["prisma.config.ts"],
      rules: { "custom-rules/prefer-bun-apis": "off" },
    },
  ],
});
