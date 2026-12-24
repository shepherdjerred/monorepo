import { recommended } from "@shepherdjerred/oxlint-config";

export default recommended({
  react: true,
  // uv virtualenvs (tools/learning) hold no TypeScript, and a concurrent `uv
  // run` may rewrite them mid-walk, so Oxlint must not descend into them.
  extraIgnores: ["**/.venv/**"],
  overrides: [
    {
      // Augmenting Vitest's ProvidedContext needs interface declaration merging.
      files: ["tests/e2e/global-setup.ts"],
      rules: { "typescript/consistent-type-definitions": "off" },
    },
  ],
});
