import { recommended } from "@shepherdjerred/oxlint-config";

export default recommended({
  overrides: [
    {
      // The image selector also runs before workspace dependencies are installed.
      files: ["src/images/image-selection-lockfile.ts"],
      rules: { "custom-rules/no-type-guards": "off" },
    },
  ],
});
