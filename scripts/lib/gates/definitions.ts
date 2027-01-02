/** Shared gate names and fixes. Train CI does not need the submit runner. */
export const ROOT_GATES: ReadonlyMap<string, string> = new Map([
  [
    "cap-ratchet",
    "bun run cap-ratchet, then shrink or split what grew, or record an improvement with --update",
  ],
  [
    "lint-ratchet",
    "bun run lint-ratchet, then remove the new findings it names",
  ],
  [
    "check-system-budgets",
    "reduce the package, or bun run check-system-budgets -- --write <package> and give the row a reason",
  ],
  ["check-flag-usage", "bun run generate-flag-usage, then commit the result"],
  [
    "mise-lock-sync",
    "bun run mise-lock-sync, then run the reported mise lock command for all CI platforms and commit mise.lock",
  ],
  [
    "toolchain-version-sync",
    "bun run toolchain-version-sync, then align the reported tool versions with .mise.toml",
  ],
  [
    "check-cargo-path-locks",
    "run cargo tree --depth 0 beside each named lockfile, review the diff and rerun bun run check-cargo-path-locks",
  ],
  [
    "check-patched-deps",
    "align resolved versions with the root patches, refresh bun.lock and rerun bun run check-patched-deps",
  ],
  [
    "check-script-migrations",
    "update scripts/script-migrations.json for retained shell scripts and rerun bun run check-script-migrations",
  ],
  [
    "check-analytics-sites",
    "bun run check-analytics-sites, then fix the named site or registry entry",
  ],
  [
    "check-image-workspace-copies",
    "copy the missing workspace into each named Dockerfile stage and rerun bun run check-image-workspace-copies",
  ],
  [
    "check-test-standardization",
    "bun run check-test-standardization, then fix each violation it names",
  ],
  ["ruff", "bun run ruff, then fix the Python findings"],
  ["jscpd", "bun run jscpd, then share the duplicated code"],
  // --ci runs the full quality ratchet plus the Temporal mail check.
  ["check-suppressions", "bun run check-suppressions"],
  ["check-config-suppressions", "bun run check-config-suppressions"],
  ["check-language-coverage", "bun run check-language-coverage"],
  ["check-xml-wellformed", "bun run check-xml-wellformed"],
  ["check-yaml-lint", "bun run check-yaml-lint"],
  ["check-css-lint", "bun run check-css-lint"],
  ["check-js-lint", "bun run check-js-lint"],
  ["check-html-lint", "bun run check-html-lint"],
  ["check-toml-lint", "bun run check-toml-lint"],
  ["check-terraform-format", "bun run check-terraform-format"],
  ["check-single-owners", "bun run check-single-owners"],
  ["check-platform-conventions", "bun run check-platform-conventions"],
  ["check-retired-services", "bun run check-retired-services"],
  ["check-flyway-migrations", "bun run check-flyway-migrations"],
  ["compliance-check", "bun run compliance-check"],
]);

/**
 * What a Merge Train also runs before naming a member. A git-spice submit
 * runs `check-large-change` separately for the selected branches, since the
 * tip may combine many PRs. The train always runs `shfmt`, even when a developer's
 * platform lacks the pinned fish binary.
 */
export const TRAIN_GATES: ReadonlyMap<string, string> = new Map([
  ...ROOT_GATES,
  [
    "check-large-change",
    "bun run check-large-change, then split the change or add config/large-changes/<branch-name>.json",
  ],
  [
    "shfmt",
    "bun run shfmt, then use shfmt -i 2 -ci -bn -w <file> or fish --no-config -c 'fish_indent -w -- $argv' <file>",
  ],
]);

// Only these Dockerfiles are deliberately broken by the live regression
// fixtures. The general image copy check still runs for every submission.
export const COPY_TEST = [
  "ci/scripts/images/guards/dockerfile-workspace-closure.test.ts",
  "ci/scripts/images/guards/dockerfile-stage-entrypoints.ts",
  "ci/scripts/images/guards/dockerfile-installs.ts",
  "ci/scripts/images/guards/dockerfile-workspace-closure.ts",
  "ci/scripts/images/guards/dockerfile-aot.ts",
  "ci/scripts/images/guards/workspace-import-graph.ts",
  "scripts/checks/ci/aot-type-imports.ts",
  ...[
    "charts",
    "errors",
    "finance",
    "flags",
    "mailbox",
    "storm-stats",
    "temporal",
  ].map((name) => `packages/${name}/Dockerfile`),
] as const;

// Keep task IDs stable across the integrated tree, main and train prefixes.
// Only register resource entrypoints with a matching chart contract.
export const RESOURCE_CHARTS: readonly string[] = [
  "agents",
  "analytics",
  "antispam",
  "artifacts",
  "browser/index",
  "charts",
  "ci-cache",
  "errors",
  "experiments",
  "feeds",
  "finance/index",
  "flags",
  "llm-gateway",
  "mail",
  "mailbox/index",
  "storm-account",
  "storm-stats",
  "test-engine",
];

// Only Tracker, Alert Dashboard and Sonarr have rendered workload and Argo
// snapshots. Include their shared constructs without selecting every chart.
export const RENDERED_INPUTS: readonly string[] = [
  "cdk8s-charts/media/media.ts",
  "cdk8s-charts/platform/alert-dashboard.ts",
  "cdk8s-charts/platform/tracker.ts",
  "misc/first-party/endpoint.ts",
  "misc/first-party/kubelet-probes.ts",
  "misc/first-party/postgres-database.ts",
  "misc/first-party/runtime-env.ts",
  "misc/first-party/web-service.ts",
  "misc/first-party/workload-parts.ts",
  "misc/llm/gateway-tokens.ts",
  "misc/network-policies.ts",
  "misc/third-party/linuxserver-app.ts",
  "resources/alert-dashboard/index.ts",
  "resources/alert-dashboard/network-policy.ts",
  "resources/alert-dashboard/sqlite-import.ts",
  "resources/argo-applications/apps/tracker.ts",
  "resources/argo-applications/media/media.ts",
  "resources/argo-applications/observability/alert-dashboard.ts",
  "resources/merge/hub.ts",
  "resources/merge/producers.ts",
  "resources/torrents/media-app-egress.ts",
  "resources/torrents/sonarr.ts",
  "resources/tracker/index.ts",
  ...["alert-dashboard", "sonarr", "tracker"].flatMap((name) => [
    `testing/fixtures/first-party-snapshots/${name}.yaml`,
    `testing/fixtures/first-party-snapshots/${name}.application.yaml`,
  ]),
];
