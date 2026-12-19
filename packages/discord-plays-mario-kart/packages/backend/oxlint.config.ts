import { recommended } from "@shepherdjerred/oxlint-config";

export default recommended({
  overrides: [
    {
      // prisma.config.ts is loaded by the Prisma CLI, where process.env (not
      // Bun.env) is the right API. Mirrors the birmel backend.
      files: ["prisma.config.ts"],
      rules: {
        "custom-rules/prefer-bun-apis": "off",
      },
    },
  ],
});
