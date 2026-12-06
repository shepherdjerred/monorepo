import { recommended } from "@shepherdjerred/oxlint-config";

export default recommended({
  extraIgnores: ["scripts/**"],
  rules: {
    "no-console": "off",
  },
  overrides: [
    {
      files: ["src/index.ts"],
      rules: { "max-lines": ["error", 750] },
    },
    {
      files: ["src/lib/**/*.ts"],
      rules: { "custom-rules/no-parent-imports": "off" },
    },
  ],
});
