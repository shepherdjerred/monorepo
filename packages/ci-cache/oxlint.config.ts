import { recommended } from "@shepherdjerred/oxlint-config";

export default recommended({
  react: true,
  extraIgnores: ["dist/**", "target/**", "test-results/**", "oxlint.config.ts"],
  overrides: [
    {
      files: ["vite.config.ts"],
      // Tool subprocesses also load Vite config under Node.
      rules: { "custom-rules/prefer-bun-apis": "off" },
    },
  ],
});
