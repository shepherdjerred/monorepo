import type { CiImages } from "#src/images.ts";
import { STAGE_SITE_ARCHIVES } from "#src/pipeline/lanes/site-archive-handoff.ts";
import { mergeProducerGrants } from "#src/pipeline/merge/producer.ts";
import type { CiStep } from "#src/pipeline/model.ts";
import { VERIFY_TIER } from "#src/pipeline/tiers.ts";
import {
  DELIVERY_ARCHIVE_KEYS,
  HANDOFF_KEYS,
  GITHUB_DOWNLOAD,
  grant,
} from "#src/pipeline/lanes/tofu.ts";

/**
 * Immutable static site archives and package publishing.
 *
 * Both lanes select per-target inside the step rather than at pipeline level,
 * because one lane covers many sites (or two publish groups) and each has its
 * own answer. Selection decides whether the LANE runs; the step decides which
 * targets within it do.
 */

/** Sites built from source in this step, with the workspace each needs. */
const SOURCE_BUILT_SITES: readonly {
  readonly lane: string;
  readonly site: string;
  readonly filter: string;
  readonly extraFilters?: readonly string[];
}[] = [
  {
    lane: "site-statically-typed",
    site: "statically-typed",
    filter: "'@shepherdjerred/statically-typed'",
  },
  { lane: "site-webring", site: "webring", filter: "webring" },
  {
    lane: "site-cooklang",
    site: "cooklang-rich-preview",
    filter: "'@shepherdjerred/cooklang-rich-preview'",
  },
  { lane: "site-stocks", site: "stocks-sjer-red", filter: "stocks-sjer-red" },
  {
    lane: "site-landing-pages",
    site: "landing-pages",
    filter: "'@shepherdjerred/landing-pages'",
  },
  {
    lane: "site-cross-compilers",
    site: "cross-compilers-site",
    filter: "'@shepherdjerred/cross-compilers-site'",
  },
  {
    lane: "site-better-skill-capped",
    site: "better-skill-capped",
    filter: "better-skill-capped",
  },
  // The build reaches @shepherdjerred/glitter-context through Glitter's
  // declared workspace dependency; direct-filter the producer so its build
  // toolchain is installed under Bun's isolated linker even when Storybook
  // is not selected.
  {
    lane: "site-glitter",
    site: "glitter",
    filter: "glitter",
    extraFilters: ["--filter '@shepherdjerred/glitter-context'"],
  },
  {
    lane: "site-glitter-boys",
    site: "glitter-boys",
    filter: "'@shepherdjerred/glitter-boys'",
    extraFilters: ["--filter astro-opengraph-images"],
  },
  {
    lane: "site-ts-mc-docs",
    site: "ts-mc-docs",
    filter: "'@shepherdjerred/ts-mc-docs'",
  },
];

/**
 * The Scout Storybook catalogs.
 *
 * Their own entry rather than another SOURCE_BUILT_SITES row: the catalog
 * packages consume source exports from their workspace dependencies, but
 * `@scout-for-lol/data` reaches the llm-models and glitter-context catalogs
 * through dist-only exports. Those two are direct-filtered so the install
 * gives them their build toolchain, then compiled before the site is
 * assembled. `turbo run` would be the obvious way to do that and is exactly
 * wrong here: the lane's install is filtered, so `^build` cannot resolve.
 */
const STORYBOOK_SITE = {
  lane: "site-scout-design-system",
  site: "scout-design-system",
  filters:
    "--filter '@scout-for-lol/design-system' --filter '@scout-for-lol/app' --filter '@shepherdjerred/llm-models' --filter '@shepherdjerred/glitter-context'",
  prebuild: [
    "bun --no-install run --cwd packages/llm-models build",
    "bun --no-install run --cwd packages/glitter-context build",
  ],
} as const;

/** Sites deployed from a bundle another lane already built. */
const PREBUILT_SITES = [
  { lane: "site-sjer-red", site: "sjer.red", artifact: "sjer-red-dist" },
  { lane: "site-resume", site: "resume", artifact: "resume-pdf" },
  { lane: "site-wiki", site: "wiki", artifact: "wiki-dist" },
] as const;

function siteCommands(parallelArchives: boolean): string[] {
  const archiveFlag = " --archive";
  const lines: string[] = [
    ". ci/scripts/toolchain.sh",
    // Prebuilt-only deploys still call ci-artifact from the root scripts.
    "filters=(--filter '@shepherdjerred/root-scripts')",
  ];

  for (const { lane, filter, extraFilters } of SOURCE_BUILT_SITES) {
    const allFilters = [`--filter ${filter}`, ...(extraFilters ?? [])].join(
      " ",
    );
    lines.push(
      `${lane.replaceAll("-", "_")}=false`,
      `if bun --no-install ci/scripts/selectors/ci-changed.ts ${lane}; then`,
      `  ${lane.replaceAll("-", "_")}=true`,
      `  filters+=(${allFilters})`,
      "fi",
    );
  }
  const storybookFlag = STORYBOOK_SITE.lane.replaceAll("-", "_");
  lines.push(
    `${storybookFlag}=false`,
    `if bun --no-install ci/scripts/selectors/ci-changed.ts ${STORYBOOK_SITE.lane}; then`,
    `  ${storybookFlag}=true`,
    `  filters+=(${STORYBOOK_SITE.filters})`,
    "fi",
  );

  for (const { lane } of PREBUILT_SITES) {
    lines.push(
      `${lane.replaceAll("-", "_")}=false`,
      `if bun --no-install ci/scripts/selectors/ci-changed.ts ${lane}; then ${lane.replaceAll("-", "_")}=true; fi`,
    );
  }

  lines.push(
    'ci/scripts/bun-install.sh --frozen-lockfile "${filters[@]}"',
    "mkdir -p .delivery-artifacts",
  );

  for (const { lane, site, artifact } of PREBUILT_SITES) {
    const flag = lane.replaceAll("-", "_");
    lines.push(
      `if [ "$${flag}" = "true" ]; then`,
      `  bun --no-install scripts/ci/ci-artifact.ts get ${artifact}`,
      `  bun --no-install scripts/release/deploy-site.ts ${site} --prebuilt${archiveFlag}`,
      "fi",
    );
  }
  for (const { lane, site } of SOURCE_BUILT_SITES) {
    const flag = lane.replaceAll("-", "_");
    lines.push(
      `if [ "$${flag}" = "true" ]; then bun --no-install scripts/release/deploy-site.ts ${site}${archiveFlag}; fi`,
    );
  }
  lines.push(
    `if [ "$${storybookFlag}" = "true" ]; then`,
    ...STORYBOOK_SITE.prebuild.map((command) => `  ${command}`),
    `  bun --no-install scripts/release/deploy-site.ts ${STORYBOOK_SITE.site}${archiveFlag}`,
    "fi",
  );

  // Without Delivery publication this workflow remains the only place to
  // validate the combined handoff, so it still needs Scout's receipts.
  lines.push(
    parallelArchives
      ? STAGE_SITE_ARCHIVES
      : "bun --no-install scripts/ci/write-site-archive-handoff.ts",
  );

  return lines;
}

/**
 * npm and Obsidian publishing for changed packages. webring is a Delivery
 * channel environment whose deployment publishes to npm (X12), so CI does not
 * build or publish it here.
 */
function packagePublishCommands(): string[] {
  const npmPackages = [
    {
      filter: "astro-opengraph-images",
      directory: "packages/astro-opengraph-images",
    },
    {
      filter: "'@shepherdjerred/helm-types'",
      directory: "packages/homelab/src/helm-types",
    },
  ];
  return [
    "npm_changed=true",
    "cooklang_changed=true",
    "if ! bun --no-install ci/scripts/selectors/ci-changed.ts npm; then npm_changed=false; fi",
    "if ! bun --no-install ci/scripts/selectors/ci-changed.ts cooklang; then cooklang_changed=false; fi",
    'if [ "$npm_changed" != "true" ] && [ "$cooklang_changed" != "true" ]; then exit 0; fi',
    ". ci/scripts/toolchain.sh",
    "filters=(--filter '@shepherdjerred/root-scripts')",
    'if [ "$npm_changed" = "true" ]; then',
    `  filters+=(${[...npmPackages.map((pkg) => `--filter ${pkg.filter}`), "--filter '@shepherdjerred/home-assistant'"].join(" ")})`,
    "fi",
    'if [ "$cooklang_changed" = "true" ]; then filters+=(--filter cooklang-for-obsidian); fi',
    'ci/scripts/bun-install.sh --frozen-lockfile "${filters[@]}"',
    'if [ "$npm_changed" = "true" ]; then',
    ...npmPackages.map(
      (pkg) => `  bun --no-install run --cwd ${pkg.directory} publish:npm`,
    ),
    // Home Assistant cannot publish `latest` before its first release tag
    // exists. Exit status 2 from ls-remote means "no matching ref", which
    // is the expected pre-release state; anything else is a real failure
    // and must not be mistaken for it.
    "  home_assistant_release_state=published",
    "  set +e",
    "  git ls-remote --exit-code --refs origin 'refs/tags/home-assistant-v*'",
    "  home_assistant_lookup_status=$?",
    "  set -e",
    '  if [ "$home_assistant_lookup_status" -eq 2 ]; then',
    "    home_assistant_release_state=pending",
    '    echo "Home Assistant has no release tag; deferring latest publish until its initial release is merged"',
    '  elif [ "$home_assistant_lookup_status" -ne 0 ]; then',
    '    echo "failed to inspect Home Assistant release tags (status $home_assistant_lookup_status)" >&2',
    '    exit "$home_assistant_lookup_status"',
    "  fi",
    '  if [ "$home_assistant_release_state" = "published" ]; then',
    "    bun --no-install run --cwd packages/home-assistant publish:npm",
    "  fi",
    "fi",
    'if [ "$cooklang_changed" = "true" ]; then',
    "  bun --no-install run --cwd packages/cooklang-for-obsidian publish:plugin",
    "fi",
  ];
}

export function siteSteps(
  images: CiImages,
  browserWorkflows: readonly string[],
  parallelArchives: boolean,
): CiStep[] {
  return [
    {
      key: "sites",
      label: "publish site archives",
      image: images.base,
      commands: siteCommands(parallelArchives),
      dependsOn: [
        "verify",
        ...browserWorkflows,
        "resume-build",
        ...(parallelArchives ? [] : ["scout-site-archives"]),
      ],
      timeoutMinutes: 30,
      resources: VERIFY_TIER,
      defaultBranchOnly: true,
      concurrency: {
        limit: 1,
        group: parallelArchives ? "independent-site-archives" : "site-archives",
      },
      secrets: [GITHUB_DOWNLOAD, ...DELIVERY_ARCHIVE_KEYS, ...HANDOFF_KEYS],
    },
    {
      key: "publish",
      label: "publish packages",
      image: images.base,
      commands: packagePublishCommands(),
      dependsOn: ["verify", "release-please"],
      timeoutMinutes: 60,
      resources: VERIFY_TIER,
      defaultBranchOnly: true,
      concurrency: { limit: 1, group: "package-publish" },
      secrets: [
        GITHUB_DOWNLOAD,
        grant("ci-npm-credentials", "NPM_TOKEN"),
        ...mergeProducerGrants("cooklang-release"),
        grant("ci-github-credentials", "GITHUB_APP_ID"),
        grant("ci-github-credentials", "GITHUB_APP_INSTALLATION_ID"),
        grant("ci-github-credentials", "GITHUB_APP_PRIVATE_KEY"),
      ],
    },
  ];
}
