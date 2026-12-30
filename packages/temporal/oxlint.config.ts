import { recommended } from "@shepherdjerred/oxlint-config";

export default recommended({
  overrides: [
    {
      // The start check must finish before the next import runs, so it cannot
      // await. Bun.file() has no synchronous read.
      files: ["src/lib/worker-environment/guard.ts"],
      rules: {
        "no-restricted-imports": "off",
      },
    },
    {
      // Imported by Temporal workflow tests executed under Node.js (node vitest.mjs), where Bun is unavailable.
      files: ["src/lib/fixtures/temporal-lease.ts"],
      rules: {
        "no-restricted-imports": "off",
      },
    },
    {
      files: ["src/**/*.ts"],
      rules: {
        "custom-rules/no-restricted-syntax": [
          "error",
          {
            selector:
              "CallExpression[callee.object.name='Bun'][callee.property.name=/^spawn(Sync)?$/]:not(:has(Property[key.name='env']))",
            message:
              "Pass `env` (usually Bun.env). Without it Bun hands the child the environment this process started with, including the LLM gateway keys that take-workload-keys removed.",
          },
        ],
      },
    },
  ],
});
