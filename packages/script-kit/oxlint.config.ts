import { recommended } from "@shepherdjerred/oxlint-config";

export default recommended({
  overrides: [
    {
      // Imported by Temporal workflow tests executed under Node.js (node vitest.mjs), where Bun is unavailable.
      files: ["src/temporal-tend-lease.ts"],
      rules: {
        "no-restricted-imports": "off",
      },
    },
  ],
});
