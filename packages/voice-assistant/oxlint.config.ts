import { recommended } from "@shepherdjerred/oxlint-config";

export default recommended({
  overrides: [
    {
      // The package entry is deliberately a barrel over this package's own modules.
      files: ["src/index.ts"],
      rules: {
        "custom-rules/no-re-exports": "off",
      },
    },
  ],
});
