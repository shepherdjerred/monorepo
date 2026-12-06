import { recommended } from "@shepherdjerred/oxlint-config";

export default recommended({
  react: true,
  overrides: [
    {
      // The package entrypoint gathers the public API.
      files: ["src/index.ts"],
      rules: {
        "custom-rules/no-re-exports": "off",
      },
    },
    {
      // The entrypoint still exports the deprecated page kit, and its tests
      // still cover it, until the page kit is deleted (K1).
      files: [
        "src/index.ts",
        "src/components/button.tsx",
        "src/components/page-kit/page.test.tsx",
        "src/components/components.test.tsx",
      ],
      rules: {
        "typescript/no-deprecated": "off",
      },
    },
  ],
});
