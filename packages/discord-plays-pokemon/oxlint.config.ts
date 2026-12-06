import { recommended } from "@shepherdjerred/oxlint-config";

export default recommended({
  overrides: [
    {
      files: ["scripts/**/*.ts"],
      rules: {
        "no-console": "off",
      },
    },
  ],
});
