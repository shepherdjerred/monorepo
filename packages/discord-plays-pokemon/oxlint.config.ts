import { recommended } from "@shepherdjerred/oxlint-config";

export default recommended({
  extraIgnores: ["packages/**"],
  overrides: [
    {
      files: ["scripts/**/*.ts"],
      rules: {
        "no-console": "off",
      },
    },
  ],
});
