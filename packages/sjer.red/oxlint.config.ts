import { recommended } from "@shepherdjerred/oxlint-config";

export default recommended({
  extraIgnores: ["src/env.d.ts", "oxlint.config.ts"],
  overrides: [
    {
      files: ["astro.config.*", "playwright.config.*"],
      rules: {
        "no-restricted-globals": [
          "error",
          {
            name: "Bun",
            message:
              "Bun globals are not available in Astro/Playwright config files. Use Node.js APIs instead.",
          },
        ],
        "custom-rules/prefer-bun-apis": "off",
      },
    },
    {
      // Playwright evaluates playwright.config.ts under Node.js, where Bun.spawnSync is unavailable.
      files: ["playwright.config.ts"],
      rules: {
        "no-restricted-imports": "off",
      },
    },
  ],
});
