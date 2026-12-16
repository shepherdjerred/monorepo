import { recommended } from "@shepherdjerred/oxlint-config";

export default recommended({
  react: true,
  extraIgnores: ["generated/**", "dist/**"],
  overrides: [
    {
      files: ["prisma.config.ts"],
      // The Prisma CLI loads this file under Node.
      rules: { "custom-rules/prefer-bun-apis": "off" },
    },
    {
      // Monaco owns this editor's DOM and its text model. The component mirrors
      // controlled props (text loaded from outside, aria attributes) into that
      // external widget after each commit, which is what effects are for.
      files: ["src/client/monaco/json-editor.tsx"],
      rules: { "custom-rules/no-use-effect": "off" },
    },
    {
      // Vite ?worker virtual imports expose a synthetic default Worker constructor not present in the underlying .js file.
      files: ["src/client/monaco/runtime.ts"],
      rules: { "import/default": "off" },
    },
  ],
});
