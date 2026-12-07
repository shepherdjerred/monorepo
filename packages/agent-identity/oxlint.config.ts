import { recommended } from "@shepherdjerred/oxlint-config";

export default recommended({
  overrides: [
    {
      files: ["src/index.ts"],
      rules: {
        "custom-rules/no-re-exports": "off",
      },
    },
  ],
});
