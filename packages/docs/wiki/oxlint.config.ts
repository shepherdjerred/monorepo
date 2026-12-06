import { recommended } from "@shepherdjerred/oxlint-config";

export default recommended({
  extraIgnores: [
    ".astro/**",
    "dist/**",
    "src/env.d.ts",
    "oxlint.config.ts",
    "eslint.config.astro.ts",
  ],
  overrides: [
    {
      files: ["astro.config.ts", "playwright.config.ts"],
      rules: {
        "no-restricted-globals": [
          "error",
          {
            name: "Bun",
            message:
              "Bun globals are not available in Astro/Playwright config files. Use Node.js APIs instead.",
          },
        ],
        "no-restricted-imports": "off",
        "custom-rules/prefer-bun-apis": "off",
      },
    },
  ],
});
