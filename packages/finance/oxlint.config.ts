import { recommended } from "@shepherdjerred/oxlint-config";

export default recommended({
  overrides: [
    {
      files: ["src/**/*.ts"],
      rules: { "custom-rules/prefer-structured-logging": "error" },
    },
  ],
});
