import { recommended } from "@shepherdjerred/oxlint-config";

export default recommended({
  overrides: [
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
