import { recommended } from "@shepherdjerred/oxlint-config";

export default recommended({
  react: true,
  overrides: [
    {
      // The package entrypoints gather the public API.
      files: ["src/index.ts", "src/testing.tsx"],
      rules: {
        "custom-rules/no-re-exports": "off",
      },
    },
  ],
});
