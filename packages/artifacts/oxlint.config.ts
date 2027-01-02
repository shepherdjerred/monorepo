import { recommended } from "@shepherdjerred/oxlint-config";

export default recommended({
  react: true,
  overrides: [
    {
      files: ["prisma.config.ts", "playwright.config.ts"],
      rules: { "custom-rules/prefer-bun-apis": "off" },
    },
  ],
});
