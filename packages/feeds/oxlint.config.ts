import { recommended } from "@shepherdjerred/oxlint-config";

export default recommended({
  react: true,
  overrides: [
    {
      files: ["prisma.config.ts"],
      // The Prisma CLI loads this file under Node.
      rules: { "custom-rules/prefer-bun-apis": "off" },
    },
  ],
});
