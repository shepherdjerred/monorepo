import { recommended } from "@shepherdjerred/oxlint-config";

export default recommended({
  extraIgnores: ["data/**"],
  overrides: [
    {
      // Loaded by the Prisma CLI, which is not guaranteed to be the Bun runtime,
      // so `Bun.env` is not available here.
      files: ["prisma.config.ts"],
      rules: {
        "custom-rules/prefer-bun-apis": "off",
      },
    },
  ],
});
