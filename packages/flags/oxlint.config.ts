import { recommended } from "@shepherdjerred/oxlint-config";

export default recommended({
  react: true,
  overrides: [
    {
      // Vite ?worker virtual imports expose a synthetic default Worker constructor not present in the underlying .js file.
      files: ["src/client/monaco/runtime.ts"],
      rules: { "import/default": "off" },
    },
  ],
});
