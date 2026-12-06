import { recommended } from "@shepherdjerred/oxlint-config";

export default recommended({
  extraIgnores: ["src/protocol/generated.ts", "oxlint.config.ts"],
  rules: {
    "no-console": "off",
    "custom-rules/no-parent-imports": "off",
  },
  overrides: [
    {
      files: ["prisma.config.ts"],
      rules: {
        "custom-rules/prefer-bun-apis": "off",
      },
    },
  ],
});
