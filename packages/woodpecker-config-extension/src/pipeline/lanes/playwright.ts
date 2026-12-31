import type { CiImages } from "#src/images.ts";
import { nightlyConcurrency } from "#src/pipeline/lanes/nightly-concurrency.ts";
import {
  stackBaseCommands,
  type StackVerification,
} from "#src/pipeline/merge/stack.ts";
import { HANDOFF_KEYS } from "#src/pipeline/lanes/tofu.ts";
import type { CiStep } from "#src/pipeline/model.ts";
import { BROWSER_TIER } from "#src/pipeline/tiers.ts";
import { diagnosticCommands } from "#src/pipeline/diagnostics.ts";
import { GLOBAL_SELECTOR_INPUTS } from "#src/pipeline/inputs.ts";
import { BUN_CACHE, BUN_CACHE_CONTROL } from "#src/pipeline/cache.ts";
import {
  GIT_MAINTENANCE_OFF,
  mergeTrainBaseCommands,
  SHALLOW_HISTORY_DEPTH,
} from "#src/pipeline/git-history.ts";
import {
  TURBO_CACHE_TOKEN,
  TURBO_REMOTE_CACHE_ENVIRONMENT,
} from "#src/pipeline/turbo-cache.ts";
import {
  TEST_ENGINE_INGEST_ENVIRONMENT,
  TEST_ENGINE_INGEST_TOKEN,
} from "#src/pipeline/test-engine-ingest.ts";
import { MERGE_TRAIN_BROWSER_PARTITION_INCLUDE } from "#src/pipeline/lanes/playwright-train-paths.ts";

const BROWSER_RUNNER =
  "bun --no-install ci/scripts/selection/run-playwright.ts";
const PARTITION_MODULE = "ci/scripts/selection/playwright-partition.ts";
const IS_IMAGE_PROMOTION_PR =
  '[ "$CI_PIPELINE_EVENT" = "pull_request" ] || [ "$CI_PIPELINE_EVENT" = "pull_request_metadata" ]';

const APPS_BROWSER_WORKFLOW = "playwright-apps-e2e";
const MEDIA_BROWSER_WORKFLOW = "playwright-media-e2e";
export const BROWSER_WORKFLOWS = [
  "playwright-e2e",
  APPS_BROWSER_WORKFLOW,
  MEDIA_BROWSER_WORKFLOW,
] as const;

/**
 * Main shares the browser suites across three parallel pods. The checked-out
 * runner assigns targets to partitions, so older revisions keep their own
 * assignments. Sites wait for all three workflows and the primary browser
 * workflow provides the tested site bundles. Each package keeps its
 * Playwright and Vitest browser-mode suites in the same partition.
 *
 * Merge trains use the same three partitioned workflows (without publishing
 * site bundles). With `woodpecker-merge-train-browser-gate-enabled` on, each
 * partition triggers on its own affected browser/console globs; with the kill
 * switch off, all three fall back to `ci/ci-playwright/**` only (AI-2194).
 *
 * Playwright image promotion PRs and owner benchmarks keep the full browser
 * workflow. Other PRs do not run this lane.
 */
export function playwrightSteps(
  images: CiImages,
  changedBase = "",
  publishArtifacts = true,
  verification?: {
    readonly stack?: StackVerification | undefined;
    readonly mergeTrainBase?: string | undefined;
    readonly browserBase?: string | undefined;
    readonly partitioned?: boolean | undefined;
    readonly mergeTrainBrowserGateEnabled?: boolean | undefined;
  },
): CiStep[] {
  const partitioned =
    verification?.partitioned ??
    (publishArtifacts || verification?.mergeTrainBase !== undefined);
  const shared = {
    mergeTrainBase: verification?.mergeTrainBase,
    browserBase: verification?.browserBase,
    mergeTrainBrowserGateEnabled: verification?.mergeTrainBrowserGateEnabled,
  };
  const primary = browserStep("playwright-e2e", images, changedBase, {
    publishArtifacts,
    partitioned,
    stack: verification?.stack,
    ...shared,
  });
  return partitioned
    ? [
        primary,
        browserStep(APPS_BROWSER_WORKFLOW, images, changedBase, {
          publishArtifacts: false,
          partitioned: true,
          ...shared,
        }),
        browserStep(MEDIA_BROWSER_WORKFLOW, images, changedBase, {
          publishArtifacts: false,
          partitioned: true,
          ...shared,
        }),
      ]
    : [primary];
}

/**
 * Every browser suite in the nightly request, in the same three partitions as
 * main and under the same names, so diagnostics, Test Engine and the RAM
 * scratch profile treat them alike. Main runs only the suites a push affects.
 * It publishes no bundle: `sites` ships only what main tested. One pod gets
 * longer than on main because each partition runs in full.
 */
export function nightlyPlaywrightSteps(images: CiImages): CiStep[] {
  return BROWSER_WORKFLOWS.map((key) => ({
    ...browserStep(key, images, "", {
      publishArtifacts: false,
      partitioned: true,
    }),
    dependsOn: [],
    timeoutMinutes: 60,
    concurrency: nightlyConcurrency(key),
  }));
}

type BrowserWorkflowKey = (typeof BROWSER_WORKFLOWS)[number];

function browserPartitionConfig(
  key: BrowserWorkflowKey,
  partitioned: boolean,
): {
  readonly label: string;
  readonly command: string;
  readonly historicalSource: string | undefined;
} {
  if (key === MEDIA_BROWSER_WORKFLOW) {
    return {
      label: "playwright e2e (Media, TaskNotes and Delivery)",
      command: `${BROWSER_RUNNER} --partition media`,
      historicalSource: `if [ ! -f ${PARTITION_MODULE} ]; then echo 'This source predates browser partitioning. The paired browser workflow runs the full selection.'; exit 0; fi`,
    };
  }
  if (key === APPS_BROWSER_WORKFLOW) {
    return {
      label: "playwright e2e (Apps)",
      command: `${BROWSER_RUNNER} --partition apps`,
      historicalSource: `if [ ! -f ${PARTITION_MODULE} ] || ! grep -q '"apps"' ${PARTITION_MODULE}; then echo 'This source predates the apps browser partition. The paired primary workflow runs those targets.'; exit 0; fi`,
    };
  }
  const command = partitioned
    ? `if ${IS_IMAGE_PROMOTION_PR} || [ ! -f ${PARTITION_MODULE} ]; then ${BROWSER_RUNNER}; else ${BROWSER_RUNNER} --partition primary; fi`
    : BROWSER_RUNNER;
  return {
    label: "playwright e2e",
    command,
    historicalSource: undefined,
  };
}

function pullRequestIncludeFor(
  key: BrowserWorkflowKey,
  mergeTrainBase: string | undefined,
  mergeTrainBrowserGateEnabled: boolean,
): readonly string[] | undefined {
  if (mergeTrainBase === undefined) {
    return key === "playwright-e2e" ? ["ci/ci-playwright/**"] : undefined;
  }
  return mergeTrainBrowserGateEnabled
    ? MERGE_TRAIN_BROWSER_PARTITION_INCLUDE[key]
    : ["ci/ci-playwright/**"];
}

function browserStep(
  key: BrowserWorkflowKey,
  images: CiImages,
  changedBase: string,
  {
    publishArtifacts,
    partitioned = publishArtifacts,
    stack,
    mergeTrainBase,
    browserBase,
    mergeTrainBrowserGateEnabled = false,
  }: {
    publishArtifacts: boolean;
    /** Run only the primary partition when the secondary workflows are present. */
    partitioned?: boolean;
    stack?: StackVerification | undefined;
    mergeTrainBase?: string | undefined;
    browserBase?: string | undefined;
    mergeTrainBrowserGateEnabled?: boolean | undefined;
  },
): CiStep {
  const { label, command, historicalSource } = browserPartitionConfig(
    key,
    partitioned,
  );
  const pullRequestInclude = pullRequestIncludeFor(
    key,
    mergeTrainBase,
    mergeTrainBrowserGateEnabled,
  );
  return {
    key,
    label,
    defaultBranchOnly: true,
    // The ci-playwright promotion PR is exercised here before it
    // auto-merges: it always rewrites ci/ci-playwright/DIGEST and STATE.json
    // (ciImagePromotionFiles in ci/scripts/images/update-ci-image-pin-core.ts)
    // and bumps the @playwright/test pins, and the candidate digest is the
    // image this lane runs. Not keyed on bun.lock or package.json, which
    // would bring the lane back for most pull requests.
    // On merge trains, each partition uses either its partition-scoped globs
    // (when woodpecker-merge-train-browser-gate-enabled is on) or
    // ci/ci-playwright/** alone.
    ...(pullRequestInclude === undefined ? {} : { pullRequestInclude }),
    image: images.playwright,
    environment: {
      CI_CHANGED_BASE: changedBase,
      ...(browserBase === undefined ? {} : { CI_BROWSER_BASE: browserBase }),
      // Browser suites already hash this input; supply the actual pinned
      // image so a browser/toolchain change cannot reuse an older result.
      CI_PLAYWRIGHT_IMAGE: images.playwright,
      ...TURBO_REMOTE_CACHE_ENVIRONMENT,
      ...TEST_ENGINE_INGEST_ENVIRONMENT,
    },
    commands: [
      ...(historicalSource === undefined ? [] : [historicalSource]),
      ...diagnosticCommands(key, [
        // Postgres scope: several suites need a live database.
        "MISE_TOOLCHAIN_SCOPE=postgres . ci/scripts/toolchain.sh",
        ...GIT_MAINTENANCE_OFF,
        // A PR compares against its target branch even before main has a
        // successful Woodpecker pipeline to supply a changed-file base.
        ...(mergeTrainBase === undefined
          ? [
              `if ${IS_IMAGE_PROMOTION_PR}; then`,
              ...(stack === undefined
                ? [
                    `  if git fetch --no-tags --depth=${SHALLOW_HISTORY_DEPTH.toString()} origin "$CI_COMMIT_SHA" && git fetch --no-tags --depth=${SHALLOW_HISTORY_DEPTH.toString()} origin "$CI_COMMIT_TARGET_BRANCH"; then`,
                    '    if ! CI_CHANGED_BASE="$(git merge-base HEAD FETCH_HEAD)"; then CI_CHANGED_BASE=""; fi',
                    "  else",
                    '    CI_CHANGED_BASE=""',
                    "  fi",
                    "  export CI_CHANGED_BASE",
                  ]
                : stackBaseCommands(stack)),
              "fi",
            ]
          : mergeTrainBaseCommands(mergeTrainBase, "parent")),
        'if [ -n "$CI_CHANGED_BASE" ]; then export TURBO_SCM_BASE="$CI_CHANGED_BASE"; fi',
        // One Turbo run in a fresh workspace never reads a local cache back.
        'export TURBO_CACHE="remote:rw"',
        // Playwright configs use CI=true to enable JUnit reporters and bounded
        // workers; Woodpecker supplies CI=woodpecker by default.
        "export CI=true",
        command,
        // The suites build these bundles to test them; the deploy lane then
        // ships exactly what was tested instead of rebuilding.
        ...(publishArtifacts
          ? [
              "if [ -d packages/sjer.red/dist ]; then bun --no-install scripts/ci/ci-artifact.ts put sjer-red-dist; fi",
              "if [ -d packages/docs/wiki/dist ]; then bun --no-install scripts/ci/ci-artifact.ts put wiki-dist; fi",
            ]
          : []),
      ]),
    ],
    // This workflow builds its own Turbo prerequisites in its own workspace.
    // Completion and deployment still wait for both verification and E2E.
    timeoutMinutes: 30,
    resources: BROWSER_TIER,
    volumes: [BUN_CACHE, BUN_CACHE_CONTROL],
    secrets: [
      {
        secret: "ci-github-credentials",
        key: "GITHUB_DOWNLOAD_TOKEN",
        env: "GITHUB_DOWNLOAD_TOKEN",
      },
      TURBO_CACHE_TOKEN,
      TEST_ENGINE_INGEST_TOKEN,
      ...HANDOFF_KEYS,
    ],
    changed: {
      include: [
        ...GLOBAL_SELECTOR_INPUTS,
        "bun.lock",
        "bunfig.toml",
        "package.json",
        "turbo.json",
        "ci/scripts/selection/**",
        "scripts/ci/namespace-playwright-reports.ts",
        "scripts/ci/write-ci-report-index.ts",
        "packages/delivery/**",
        "packages/sjer.red/**",
        "packages/docs/wiki/**",
        "packages/alert-dashboard/**",
        "packages/console-ui/**",
        "packages/console-client/**",
        "packages/test-engine/**",
        "packages/flags/**",
        "packages/finance/**",
        "packages/golink/**",
        "packages/mail/**",
        "packages/charts/**",
        "packages/ci-cache/**",
        "packages/storm-livemap/**",
        "packages/storm-stats/**",
        "packages/storm-theme/**",
        "packages/streambot/**",
        "packages/browser/**",
        "packages/errors/**",
        // The console audit serves every console client from its fixture server.
        "packages/console-audit/**",
        "packages/incidents/**",
        "packages/security/**",
        "packages/feeds/**",
        "packages/artifacts/**",
        "packages/experiments/**",
        "packages/agents/**",
        "packages/analytics/**",
        "packages/media/**",
        "packages/tracker/**",
        "packages/scout-for-lol/**",
      ],
    },
  };
}
