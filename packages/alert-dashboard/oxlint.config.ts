import {
  recommended,
  restrictedNodeImportPaths,
} from "@shepherdjerred/oxlint-config";

export default recommended({
  react: true,
  extraIgnores: [
    "architecture-fixtures/**",
    "dist/**",
    "generated/**",
    "playwright-report/**",
    "test-results/**",
    "oxlint.config.ts",
  ],
  overrides: [
    {
      files: ["src/**/*.ts", "src/**/*.tsx"],
      // `#shared/time` is the Temporal gateway the rule message points to; it
      // alone converts to the `Date` that ops-model and ops-clients accept.
      excludeFiles: ["src/shared/time.ts"],
      rules: {
        "no-restricted-globals": [
          "error",
          {
            name: "Date",
            message: "Use Temporal through #shared/time instead of Date.",
          },
        ],
        // oxlint replaces rule options wholesale: restate the preset's paths.
        "no-restricted-imports": [
          "error",
          {
            paths: [
              ...restrictedNodeImportPaths,
              { name: "date-fns", message: "Use Temporal." },
              { name: "dayjs", message: "Use Temporal." },
              { name: "luxon", message: "Use Temporal." },
              { name: "moment", message: "Use Temporal." },
            ],
          },
        ],
      },
    },
    {
      files: ["playwright.config.ts", "prisma.config.ts"],
      rules: { "custom-rules/prefer-bun-apis": "off" },
    },
    {
      files: [
        "src/client/modules.ts",
        "src/server/modules.ts",
        "e2e/server.ts",
        "e2e/traces.spec.ts",
      ],
      // These files use relative imports to mount existing feature modules.
      rules: { "custom-rules/no-parent-imports": "off" },
    },
  ],
});
