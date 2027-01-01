import { recommended } from "@shepherdjerred/oxlint-config";

export default recommended({
  react: true,
  overrides: [
    {
      files: ["prisma.config.ts", "vite.config.ts"],
      rules: { "custom-rules/prefer-bun-apis": "off" },
    },
    {
      files: ["src/**/*.ts"],
      rules: { "custom-rules/prefer-structured-logging": "error" },
    },
  ],
});
