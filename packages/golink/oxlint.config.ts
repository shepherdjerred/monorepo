import { recommended } from "@shepherdjerred/oxlint-config";

export default recommended({
  react: true,
  extraIgnores: [
    "architecture-fixtures/**",
    "generated/**",
    "dist/**",
    "test-results/**",
    "oxlint.config.ts",
  ],
  overrides: [
    {
      files: ["prisma.config.ts", "vite.config.ts"],
      // Tool subprocesses also load these files under Node.
      rules: { "custom-rules/prefer-bun-apis": "off" },
    },
  ],
});
