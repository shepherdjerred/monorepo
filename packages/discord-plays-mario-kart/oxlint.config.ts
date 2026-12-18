import { recommended } from "@shepherdjerred/oxlint-config";

export default recommended({
  // The nested workspaces lint themselves with their own configs.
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
