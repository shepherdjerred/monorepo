/** Turbo's filter for every workspace. */
const EVERY_WORKSPACE = "*";

/**
 * Workspaces whose tasks read another package's files without a workspace
 * dependency on it, or files outside every workspace, so the affected package
 * graph misses them. `input` is a glob, or a directory when it ends in "/".
 *
 * Turbo's cache bounds the cost of an entry: of a selected reader's tasks, only
 * those that hash a changed file execute. `bun run check-undeclared-readers`
 * fails when a new read needs an entry here.
 */
export const UNDECLARED_READERS: readonly {
  readonly input: string;
  readonly readers: readonly string[];
}[] = [
  {
    // Verify scopes these toolchain inputs by hash, so they no longer
    // automatically select every workspace via globalDependencies.
    input: "{.mise.toml,mise.lock}",
    readers: [EVERY_WORKSPACE],
  },
  {
    // The managed image check reads chart sources to catch removed consumers.
    input: "packages/homelab/src/cdk8s/src/**/*.ts",
    readers: ["@shepherdjerred/root-scripts"],
  },
  {
    // The catalog compatibility test compares active lane references with
    // the images resolved by the deployed pipeline extension.
    input: "packages/woodpecker-config-extension/src/pipeline/**/*.ts",
    readers: ["@shepherdjerred/root-scripts"],
  },
  {
    // Script Kit checks the installed engines. The verification toolchain
    // and its tests in scripts read the lockfile to scope the engine key.
    input: "bun.lock",
    readers: ["@shepherdjerred/root-scripts", "@shepherdjerred/script-kit"],
  },
  {
    // The shared theme's title consistency test reads player pages. The docs
    // already depend on the theme, so the reverse edge would create a cycle.
    input: "packages/ts-mc-docs/src/content/docs/",
    readers: ["@shepherdjerred/storm-theme"],
  },
  {
    // The Storm's Gradle stats tests check both the wire schema and its samples.
    input: "packages/storm-stats/contracts/ingest-{v1,samples}.json",
    readers: ["@shepherdjerred/the-storm"],
  },
  {
    // The forum signs the messages in this file, and the account site checks
    // them. A workspace edge would tie the forum to every account site change.
    input: "packages/storm-account/src/server/trips/forum-ended.vectors.json",
    readers: ["@shepherdjerred/storm-forum"],
  },
  {
    // Stats commits the game's kit and map names and tests the copy against
    // these files. A workspace edge would put the game server in its image.
    input: "packages/the-storm/server/owned/plugins/TheStorm/snd/kits.yml",
    readers: ["@shepherdjerred/storm-stats"],
  },
  {
    input:
      "packages/the-storm/server/owned/plugins/TheStorm/snd/maps/*/map.yml",
    readers: ["@shepherdjerred/storm-stats"],
  },
  {
    // The same for the arenas' floor plans, bosses, vaults and classes.
    input: "packages/the-storm/server/owned/plugins/TheStorm/arena.yml",
    readers: ["@shepherdjerred/storm-stats"],
  },
  {
    input: "packages/the-storm/server/owned/plugins/TheStorm/arena/*.yml",
    readers: ["@shepherdjerred/storm-stats"],
  },
  {
    input:
      "packages/the-storm/server/owned/plugins/TheStorm/arena/arenas/colosseum.yml",
    readers: ["@shepherdjerred/storm-stats"],
  },
  {
    input:
      "packages/the-storm/plugin/modules/arena/src/main/java/com/shepherdjerred/thestorm/arena/domain/survival/SurvivalClass.java",
    readers: ["@shepherdjerred/storm-stats"],
  },
  {
    // Stats commits what the server says about tracks and tests the copy
    // against these files. A workspace edge would put the game server in its
    // image.
    input: "packages/the-storm/server/owned/plugins/TheStorm/tracks.yml",
    readers: ["@shepherdjerred/storm-stats"],
  },
  {
    input: "packages/the-storm/server/owned/plugins/TheStorm/stargates.yml",
    readers: ["@shepherdjerred/storm-stats"],
  },
  {
    input:
      "packages/the-storm/plugin/modules/tracks/src/main/resources/copy/tracks.yml",
    readers: ["@shepherdjerred/storm-stats"],
  },
  {
    // The same for the skills and everything each one unlocks.
    input:
      "packages/the-storm/plugin/modules/skills/src/main/resources/copy/skills.yml",
    readers: ["@shepherdjerred/storm-stats"],
  },
  {
    input:
      "packages/the-storm/plugin/modules/skills/src/main/java/com/shepherdjerred/thestorm/skills/domain/{Skill,SkillTier,PerkKind,AbilityRules,*Perks}.java",
    readers: ["@shepherdjerred/storm-stats"],
  },
  {
    // The same for the spells and collections the Adventure page names.
    input: "packages/the-storm/server/owned/plugins/TheStorm/spells.yml",
    readers: ["@shepherdjerred/storm-stats"],
  },
  {
    input: "packages/the-storm/server/owned/plugins/TheStorm/collections.yml",
    readers: ["@shepherdjerred/storm-stats"],
  },
  {
    // The same for the event settings the Events pages show.
    input: "packages/the-storm/server/owned/plugins/TheStorm/seasonal.yml",
    readers: ["@shepherdjerred/storm-stats"],
  },
  {
    // The shop and quest prices the Item prices pages show.
    input: "packages/the-storm/server/owned/plugins/TheStorm/shops/",
    readers: ["@shepherdjerred/storm-stats"],
  },
  {
    input: "packages/the-storm/server/owned/plugins/TheStorm/quests/",
    readers: ["@shepherdjerred/storm-stats"],
  },
  {
    // Stats tests which advancements only open a tab against the plugin's
    // catalog. A workspace edge would put the game server in its image.
    input:
      "packages/the-storm/plugin/modules/advancements/src/main/resources/datapacks/quiet-iron-pick/data/thestorm/advancement/**/*.json",
    readers: ["@shepherdjerred/storm-stats"],
  },
  {
    // Cargo path dependency. A workspace edge would make the services' browser
    // suites build Rust, which the Playwright image cannot.
    input: "packages/otel-rust/",
    readers: ["@shepherdjerred/charts", "@shepherdjerred/ci-cache"],
  },
  {
    // homelab's scripts import cdk8s modules, and its import-cycle check covers
    // both. cdk8s already depends on homelab, so the reverse edge would create
    // a cycle.
    input: "packages/homelab/src/cdk8s/",
    readers: ["homelab"],
  },
  {
    // Nested Go workspace inside packages/homelab; homelab's default Turbo
    // inputs cover images/caddy-s3proxy alongside its own scripts and tests.
    input: "packages/homelab/images/caddy-s3proxy/plugin/",
    readers: ["homelab"],
  },
  {
    // Nested Go workspace inside packages/homelab; homelab's lint, build,
    // check:talos, and tests read promotion-policy.json and seccomp files.
    input: "packages/homelab/src/talos/seccomp/",
    readers: ["homelab"],
  },
  {
    // Home Assistant monitoring must cover every entity used by an automation.
    input: "packages/temporal/src/workflows/ha/*.ts",
    readers: ["@homelab/cdk8s"],
  },
  {
    // The gateway's dashboard and alert tests compare every metric and label
    // they query with the names this Rust source emits.
    input: "packages/llm-gateway/src/metrics.rs",
    readers: ["@homelab/cdk8s"],
  },
  {
    // Body-memory metrics checked by the same gateway dashboard and alert tests.
    input: "packages/llm-gateway/src/metrics/body_memory.rs",
    readers: ["@homelab/cdk8s"],
  },
  {
    // Body-cut label values checked by the same gateway dashboard and alert tests.
    input: "packages/llm-gateway/src/types/body_cut.rs",
    readers: ["@homelab/cdk8s"],
  },
  {
    // The rest of those names.
    input: "packages/llm-gateway/src/types/rejection.rs",
    readers: ["@homelab/cdk8s"],
  },
  {
    // The typed-reference tests match each page link to the consoles' routes.
    // Tracker and Hub depend on ops-model, so the reverse edges would create
    // cycles.
    input: "packages/tracker/src/client/router.tsx",
    readers: ["@shepherdjerred/ops-model"],
  },
  {
    // The rest of those routes.
    input: "packages/alert-dashboard/src/client/{router,security-routes}.tsx",
    readers: ["@shepherdjerred/ops-model"],
  },
  {
    // The runner of every workspace's test:ci (root turbo.json).
    input:
      "scripts/ci/{ci-reporting,gradle-junit,mstest-configuration,run-ci-test,test-manifest-coverage,test-manifest-schema}.ts",
    readers: [EVERY_WORKSPACE],
  },
  {
    // The rest of that runner.
    input: "packages/script-kit/src/run-temporal-node.ts",
    readers: [EVERY_WORKSPACE],
  },
  {
    // consumers.test.ts finds the consoles by their manifests and checks that
    // each has a conformance suite. The consoles depend on console-ui, so the
    // reverse edges would create cycles.
    input: "packages/**/package.json",
    readers: ["@shepherdjerred/console-ui"],
  },
  {
    input:
      "packages/**/client/{conformance.test.ts,conformance-allowlist.json}",
    readers: ["@shepherdjerred/console-ui"],
  },
  {
    // The lint configuration that Scout's workspaces share. It sits in their
    // parent workspace, which none of them depends on.
    input: "packages/scout-for-lol/oxlint.config.ts",
    readers: [
      "@scout-for-lol/app",
      "@scout-for-lol/backend",
      "@scout-for-lol/data",
      "@scout-for-lol/design-audit",
      "@scout-for-lol/design-system",
      "@scout-for-lol/desktop",
      "@scout-for-lol/docs-site",
      "@scout-for-lol/domain",
      "@scout-for-lol/frontend",
      "@scout-for-lol/report",
      "@scout-for-lol/temporal",
    ],
  },
  // The rest are files outside every workspace. Turbo gives them to the root
  // package, so a change to one selects no workspace.
  {
    // The configuration of every workspace's tests.
    input: "vitest.config.ts",
    readers: [EVERY_WORKSPACE],
  },
  {
    // Release metadata checks use the published package list to select manifests.
    input: "release-please-config.json",
    readers: ["@shepherdjerred/root-scripts"],
  },
  {
    // Root tsconfig shim used by tsgolint when linting root vitest.config.ts.
    input: "tsconfig.json",
    readers: ["@shepherdjerred/root-scripts"],
  },
  {
    input: ".golangci.yml",
    readers: [
      "@homelab/promotion-seccomp",
      "@shepherdjerred/errors-go",
      "@shepherdjerred/terraform-provider-apple",
      "@shepherdjerred/terraform-provider-asuswrt",
      "@shepherdjerred/woodpecker-config-extension",
      "homelab",
    ],
  },
  {
    input: "clippy.toml",
    readers: [
      "@scout-for-lol/desktop",
      "@shepherdjerred/charts",
      "@shepherdjerred/ci-cache",
      "@shepherdjerred/errors-rust",
      "@shepherdjerred/facet-protocol",
      "@shepherdjerred/glitter-boys-launcher",
      "@shepherdjerred/llm-gateway",
      "@shepherdjerred/otel-rust",
    ],
  },
  {
    // Shared Errors credential-scrubber test vectors verified by non-TS SDKs.
    input: "packages/errors-config/contracts/scrub-cases.json",
    readers: ["@shepherdjerred/errors-go", "@shepherdjerred/errors-rust"],
  },
  {
    // The sites that carry the analytics snippet, and the cdk8s chart and alert
    // dashboard that list them.
    input: "config/analytics-sites.json",
    readers: [
      "@homelab/cdk8s",
      "@shepherdjerred/alert-dashboard",
      "@shepherdjerred/cooklang-rich-preview",
      "@shepherdjerred/glitter-boys",
      "@shepherdjerred/landing-pages",
      "@shepherdjerred/ts-mc-docs",
      "sjer.red",
      "stocks-sjer-red",
    ],
  },
  {
    // This crate is not a workspace, so a change to it would not run the
    // packages that compile it through a Cargo path dependency, or the tests
    // that scan every package's sources.
    input: "packages/errors-rust/src/",
    readers: [
      "@scout-for-lol/desktop",
      "@shepherdjerred/charts",
      "@shepherdjerred/ci-cache",
      "@shepherdjerred/glitter-boys-launcher",
      "@shepherdjerred/llm-gateway",
      "@shepherdjerred/root-scripts",
    ],
  },
  {
    // The rest of what those packages compile.
    input: "packages/errors-rust/Cargo.toml",
    readers: [
      "@scout-for-lol/desktop",
      "@shepherdjerred/charts",
      "@shepherdjerred/ci-cache",
      "@shepherdjerred/glitter-boys-launcher",
      "@shepherdjerred/llm-gateway",
    ],
  },
  {
    // Nor would it run the test that reads every package's manifest.
    input: "packages/errors-rust/package.json",
    readers: ["@shepherdjerred/woodpecker-config-extension"],
  },
  {
    // The app's bundled notices include the repository's license.
    input: "LICENSE",
    readers: ["tasknotes-windows"],
  },
  {
    // Repo-root .NET analyzer and metrics configuration inherited by tasknotes-windows.
    input: "{Directory.Build.props,.globalconfig,CodeMetricsConfig.txt}",
    readers: ["tasknotes-windows"],
  },
  {
    // Native apps and root-scripts inherit or test these SwiftLint rules.
    input: "packages/swift-config/.swiftlint.base.yml",
    readers: [
      "@shepherdjerred/errors-swift",
      "@shepherdjerred/iris-ios",
      "@shepherdjerred/macos-cross-compiler",
      "@shepherdjerred/macos-machine-vitals",
      "@shepherdjerred/root-scripts",
    ],
  },
  {
    // Real swift-format fixture tests validate root `.swift-format`.
    input: ".swift-format",
    readers: ["@shepherdjerred/root-scripts"],
  },
  {
    // Iris runs the repository's native project checker in typecheck.
    input: "scripts/checks/apple/check-apple-project.ts",
    readers: ["@shepherdjerred/iris-ios"],
  },
];

function matches(input: string, file: string): boolean {
  return new Bun.Glob(input.endsWith("/") ? `${input}**` : input).match(file);
}

/** The Turbo filters that select the readers of the changed files. */
export function undeclaredReaderFilters(
  changedFiles: readonly string[],
): string[] {
  return UNDECLARED_READERS.filter(({ input }) =>
    changedFiles.some((file) => matches(input, file)),
  ).flatMap(({ readers }) => readers.map((name) => `--filter=${name}`));
}
