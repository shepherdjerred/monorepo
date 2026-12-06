import { recommended } from "@shepherdjerred/oxlint-config";

export default recommended({
  overrides: [
    // Published library entry point needs re-exports
    {
      files: ["src/index.ts"],
      rules: {
        "custom-rules/no-re-exports": "off",
      },
    },
  ],
});
