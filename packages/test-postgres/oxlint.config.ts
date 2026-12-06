import { recommended } from "@shepherdjerred/oxlint-config";

export default recommended({
  overrides: [
    {
      files: ["src/read-sync.ts"],
      rules: {
        "no-restricted-imports": "off",
      },
    },
  ],
});
