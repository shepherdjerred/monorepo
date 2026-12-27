import { recommended } from "@shepherdjerred/oxlint-config";

export default recommended({
  react: true,
  extraIgnores: [
    "generated/**",
    "dist/**",
    "test-results/**",
    "playwright-report/**",
    "oxlint.config.ts",
  ],
  overrides: [
    {
      files: ["prisma.config.ts"],
      rules: { "custom-rules/prefer-bun-apis": "off" },
    },
    {
      files: ["src/automation/resolved-evidence/regex-process.ts"],
      // This subprocess boundary runs in both Bun tooling and Node Temporal workers.
      // Keep environment access portable; Bun APIs remain required elsewhere.
      rules: { "custom-rules/prefer-bun-apis": "off" },
    },
    {
      files: ["src/client/ui/motion/title-transition.ts"],
      // Tracker AI-2391: react-router 8.5+ fixes GHSA-2rq8-3rm6-2w8f and
      // GHSA-qhgm-jj2j-75wj while deprecating useViewTransitionState, whose
      // React <ViewTransition> replacement does not yet animate browser Back.
      rules: { "typescript/no-deprecated": "off" },
    },
  ],
});
