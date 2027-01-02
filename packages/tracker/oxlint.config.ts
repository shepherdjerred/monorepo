import { recommended } from "@shepherdjerred/oxlint-config";

export default recommended({
  extraIgnores: ["oxlint.config.ts"],
  react: true,
  overrides: [
    {
      files: ["prisma.config.ts", "playwright.config.ts"],
      // Tool subprocesses also load these files under Node.
      rules: { "custom-rules/prefer-bun-apis": "off" },
    },
    {
      files: [
        "src/server/**/*.ts",
        "src/infrastructure/**/*.ts",
        "src/application/**/*.ts",
        "src/domain/**/*.ts",
      ],
      rules: { "custom-rules/prefer-structured-logging": "error" },
    },
  ],
});
