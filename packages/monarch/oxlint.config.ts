import { recommended } from "@shepherdjerred/oxlint-config";

export default recommended({
  rules: {
    "no-console": "off",
  },
  overrides: [
    {
      files: ["src/lib/**/*.ts"],
      rules: { "custom-rules/no-parent-imports": "off" },
    },
  ],
});
