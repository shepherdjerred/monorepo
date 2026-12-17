import { recommended } from "@shepherdjerred/oxlint-config";

export default recommended({
  overrides: [
    {
      files: ["bin/*.ts", "scripts/*.ts", "scripts/**/*.ts"],
      rules: {
        "no-console": "off",
        "custom-rules/no-parent-imports": "off",
        "custom-rules/no-relative-packages": "off",
      },
    },
    {
      files: [
        "bin/executable_update.ts",
        "bin/executable_update_windows.ts",
        "bin/update_windows_core.ts",
        "bin/update_windows_msys2.ts",
        "bin/executable_git_cleanup.ts",
        "bin/git_cleanup_core.ts",
        "bin/codex_theme_restart_identity.ts",
        "bin/executable_herdr_new_worktree.ts",
        "bin/herdr_new_worktree_*.ts",
        "bin/*herdr_worktree_pool*.ts",
        "bin/executable_herdr_takeover.ts",
        "bin/herdr_takeover_core.ts",
        "bin/herdr_worker_cli.ts",
        "bin/executable_install_hermes_light.ts",
        "bin/hermes_light_core.ts",
      ],
      rules: {
        "unicorn/filename-case": ["error", { case: "snakeCase" }],
      },
    },
    {
      // Herdr mods are plain JS loaded by the Herdr app; the test imports the
      // mod's pure module as it ships.
      files: [
        "scripts/worktree-naming.test.ts",
        "scripts/worktree-agents.test.ts",
        "scripts/herdr-registry-subagents.test.ts",
      ],
      rules: {
        "custom-rules/require-ts-extensions": "off",
      },
    },
  ],
});
