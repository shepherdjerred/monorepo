import { recommended } from "@shepherdjerred/oxlint-config";

export default recommended({
  // Herdr mods are plain JS. Lint the quota reader and newly added graph/menu/status modules; older mods stay unlinted.
  extraIgnores: [
    "!private_dot_config/herdr-app/lib/errors.js",
    "!private_dot_config/herdr-app/mods/my-agents/quota.js",
    "!private_dot_config/herdr-app/mods/my-agents/fleet-graph.js",
    "!private_dot_config/herdr-app/mods/my-agents/initiator.js",
    "!private_dot_config/herdr-app/mods/my-agents/machines.js",
    "!private_dot_config/herdr-app/mods/my-graph/cards.js",
    "!private_dot_config/herdr-app/mods/my-graph/graph.js",
    "!private_dot_config/herdr-app/mods/my-graph/main.js",
    "!private_dot_config/herdr-app/mods/my-menu/graph-actions.js",
    "!private_dot_config/herdr-app/mods/my-menu/initiator.js",
    "!private_dot_config/herdr-app/mods/my-spaces/git.js",
    "!private_dot_config/herdr-app/mods/my-spaces/initiator.js",
    "!private_dot_config/herdr-app/mods/my-status/quota-card.js",
    "!private_dot_config/herdr-app/mods/my-takeover/bulk.js",
    "!private_dot_config/herdr-app/mods/my-takeover/bulk-ui.js",
    "!private_dot_config/herdr-app/mods/my-takeover/bulk-sessions.js",
    "!private_dot_config/herdr-app/mods/my-worktree/worker.js",
  ],
  overrides: [
    {
      files: ["bin/*.ts", "scripts/*.ts", "scripts/**/*.ts"],
      rules: {
        "no-console": "off",
        "custom-rules/no-parent-imports": "off",
      },
    },
    {
      // Deployed to ~/bin, where no package.json can define import aliases.
      files: ["bin/herdr_worktree/*.ts", "bin/takeover/*.ts"],
      rules: { "custom-rules/no-parent-imports": "off" },
    },
    {
      files: [
        "bin/executable_update.ts",
        "bin/executable_update_windows.ts",
        "bin/update_windows_core.ts",
        "bin/update_windows_msys2.ts",
        "bin/update_windows_packages.ts",
        "bin/update_windows_unelevated.ts",
        "bin/update_windows_winget.ts",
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
        "bin/executable_sign_hermes_apple_data.ts",
      ],
      rules: {
        "unicorn/filename-case": ["error", { case: "snakeCase" }],
      },
    },
    {
      // Untyped Herdr JS mods. Type-aware rules treat every value as any;
      // the JS rules still run.
      files: [
        "private_dot_config/herdr-app/lib/errors.js",
        "private_dot_config/herdr-app/mods/my-agents/quota.js",
        "private_dot_config/herdr-app/mods/my-agents/fleet-graph.js",
        "private_dot_config/herdr-app/mods/my-agents/initiator.js",
        "private_dot_config/herdr-app/mods/my-agents/machines.js",
        "private_dot_config/herdr-app/mods/my-graph/cards.js",
        "private_dot_config/herdr-app/mods/my-graph/graph.js",
        "private_dot_config/herdr-app/mods/my-graph/main.js",
        "private_dot_config/herdr-app/mods/my-menu/graph-actions.js",
        "private_dot_config/herdr-app/mods/my-menu/initiator.js",
        "private_dot_config/herdr-app/mods/my-spaces/initiator.js",
        "private_dot_config/herdr-app/mods/my-status/quota-card.js",
        "private_dot_config/herdr-app/mods/my-takeover/bulk.js",
        "private_dot_config/herdr-app/mods/my-takeover/bulk-ui.js",
        "private_dot_config/herdr-app/mods/my-takeover/bulk-sessions.js",
      ],
      rules: {
        "custom-rules/require-ts-extensions": "off",
        "typescript/no-unsafe-argument": "off",
        "typescript/no-unsafe-assignment": "off",
        "typescript/no-unsafe-call": "off",
        "typescript/no-unsafe-member-access": "off",
        "typescript/no-unsafe-return": "off",
        "typescript/restrict-plus-operands": "off",
        "typescript/restrict-template-expressions": "off",
        "typescript/strict-boolean-expressions": "off",
      },
    },
    {
      // Herdr mods are plain JS loaded by the Herdr app; the test imports the
      // mod's pure module as it ships.
      files: [
        "scripts/worktree-naming.test.ts",
        "scripts/worktree-agents.test.ts",
        "scripts/agent/herdr-machine-load.test.ts",
        "scripts/agent/herdr-errors.test.ts",
        "scripts/herdr-registry-subagents.test.ts",
      ],
      rules: {
        "custom-rules/require-ts-extensions": "off",
      },
    },
  ],
});
