import { recommended } from "@shepherdjerred/oxlint-config";

export default recommended({
  extraIgnores: ["oxlint.config.ts"],
  react: true,
  overrides: [
    {
      files: ["prisma.config.ts"],
      rules: { "custom-rules/prefer-bun-apis": "off" },
    },
    {
      // Single wire contract imported by Hub server, client, and toolkit.
      files: ["src/shared/contract.ts"],
      rules: {
        "max-lines": [
          "error",
          { max: 850, skipBlankLines: false, skipComments: true },
        ],
      },
    },
  ],
});
