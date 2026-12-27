import { recommended } from "@shepherdjerred/oxlint-config";

export default recommended({
  // Standalone mini-package (own package.json + bun.lock, outside the
  // workspace); its deps only exist after its own install, so neither the
  // scripts tsconfig nor tsgolint can type it.
  extraIgnores: ["observability/local-stack/**"],
  rules: {
    // These are operator CLIs: stdout is the interface.
    "no-console": "off",
    // Standalone script dir with no package import-alias infrastructure;
    // relative parent imports are the only way to reach shared modules.
    "custom-rules/no-parent-imports": "off",
    "custom-rules/no-relative-packages": "off",
  },
  overrides: [
    {
      // `ci/scripts` is not a workspace member (no package.json), so
      // Zod is unreachable from any file there under the isolated linker,
      // regardless of install state — a type predicate is the only way to
      // narrow parsed JSON or TOML without an `as` cast, which
      // `no-type-assertions`
      // bans outright. Enumerate the files that actually declare one instead
      // of a directory-wide `ci/scripts/**/*.ts` glob, so a future
      // script that doesn't need this escape hatch doesn't inherit it silently
      // — adding a file here is a visible, reviewable diff line.
      files: ["**/ci/scripts/macos/macos-native-preflight.ts"],
      rules: {
        "custom-rules/no-type-guards": "off",
      },
    },
    {
      // Vitest bundles the root vitest.config.ts as CJS (root package.json
      // has no "type": "module"), exports a synchronous plain config object,
      // and runs under both Node 24 (Temporal workflow suites) and Bun, so
      // realpathSync/statSync cannot use top-level await or Bun-only APIs.
      files: ["vitest.config.ts"],
      rules: {
        "no-restricted-imports": "off",
      },
    },
  ],
});
