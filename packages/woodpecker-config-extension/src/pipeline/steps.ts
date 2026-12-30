import type { CiImages } from "#src/images.ts";
import {
  stackBaseCommands,
  type StackVerification,
} from "#src/pipeline/merge/stack.ts";
import type { CiStep, ResourceTier } from "#src/pipeline/model.ts";
import {
  BUN_CACHE,
  BUN_CACHE_CONTROL,
  UV_CACHE,
  withSharedBunCache,
  withSharedToolCaches,
} from "#src/pipeline/cache.ts";
import { TURBO_VERIFY_TIER } from "#src/pipeline/tiers.ts";
import { diagnosticCommands } from "#src/pipeline/diagnostics.ts";
import { scannerSteps } from "#src/pipeline/lanes/scanners.ts";
import { alertDashboardSteps } from "#src/pipeline/lanes/alert-dashboard.ts";
import { resumeSteps } from "#src/pipeline/lanes/resume.ts";
import {
  HANDOFF_KEYS,
  tofuArchiveSteps,
  tofuValidationSteps,
} from "#src/pipeline/lanes/tofu.ts";
import {
  BROWSER_WORKFLOWS,
  playwrightSteps,
} from "#src/pipeline/lanes/playwright.ts";
import { artifactPublicationSteps } from "#src/pipeline/lanes/artifacts.ts";
import { ciImageSteps } from "#src/pipeline/lanes/ci-images.ts";
import {
  catalogReconcileSteps,
  deliveryPublicationSteps,
} from "#src/pipeline/lanes/delivery.ts";
import { scoutSteps } from "#src/pipeline/lanes/scout.ts";
import { scoutDesignAuditPullRequestSteps } from "#src/pipeline/lanes/scout-design-audit.ts";
import { siteSteps } from "#src/pipeline/lanes/sites.ts";
import { prGateSteps } from "#src/pipeline/lanes/pr-gates.ts";
import { trainGatesStep } from "#src/pipeline/lanes/train-gates.ts";
import { trainImageSmokeStep } from "#src/pipeline/lanes/train-image-smoke.ts";
import {
  TURBO_CACHE_TOKEN,
  TURBO_REMOTE_CACHE_ENVIRONMENT,
} from "#src/pipeline/turbo-cache.ts";
import {
  TEST_ENGINE_INGEST_ENVIRONMENT,
  TEST_ENGINE_INGEST_TOKEN,
} from "#src/pipeline/test-engine-ingest.ts";
import { npmPackageArchiveSteps } from "#src/pipeline/lanes/npm-packages.ts";
import { GRADLE_BUILD_CACHE_ENVIRONMENT } from "#src/pipeline/gradle-build-cache.ts";
import { SCCACHE_WEBDAV_ENVIRONMENT } from "#src/pipeline/sccache-webdav.ts";
import {
  GIT_MAINTENANCE_OFF,
  mergeTrainBaseCommands,
  SHALLOW_HISTORY_DEPTH,
} from "#src/pipeline/git-history.ts";

const HISTORY_DEPTH = SHALLOW_HISTORY_DEPTH.toString();

/**
 * The CI graph, as data.
 *
 * Step keys are stable: the generated workflow names, the
 * `ci.sjer.red/step-key` pod label, required checks and triage all key off
 * them, so renaming one is a deliberate migration.
 *
 * The macOS and Windows compiler image builds remain paused. Their sources
 * stay in the repository so a separate reliability decision can restore them.
 */

/**
 * Load the shared toolchain, then install exactly what the lane needs.
 *
 * `bun --no-install` throughout: a fresh pod must never trigger Bun's implicit
 * auto-install, which would silently resolve versions the lockfile does not
 * pin.
 */
export function verifyCommands(options: {
  readonly remoteCache: boolean;
  readonly publishHandoff: boolean;
  readonly stack?: StackVerification | undefined;
  readonly mergeTrainBase?: string | undefined;
}): string[] {
  const commands = [
    ". ci/scripts/toolchain.sh",
    "ci/scripts/bun-install.sh --frozen-lockfile",
    // The workspace is discarded after this step; automatic maintenance would
    // only write a commit graph and pack index that nothing reads back.
    ...GIT_MAINTENANCE_OFF,
    // Woodpecker's shallow clone omits the default branch history. Fetch it
    // for the initial main predecessor and the PR coverage fallback. The
    // golden workspace already holds this history (git-history.ts), so only
    // commits newer than the golden cross the wire.
    `git fetch --no-tags --depth=${HISTORY_DEPTH} origin "$CI_REPO_DEFAULT_BRANCH"`,
    'git update-ref "refs/remotes/origin/$CI_REPO_DEFAULT_BRANCH" FETCH_HEAD',
    ...(options.mergeTrainBase === undefined
      ? [
          'if [ "$CI_PIPELINE_EVENT" = "pull_request" ] || [ "$CI_PIPELINE_EVENT" = "pull_request_metadata" ]; then',
          ...(options.stack === undefined
            ? [
                // Deepen the PR head separately, then fetch its target last so FETCH_HEAD
                // unambiguously names the target branch for the merge-base calculation.
                `  if git fetch --no-tags --depth=${HISTORY_DEPTH} origin "$CI_COMMIT_SHA" && git fetch --no-tags --depth=${HISTORY_DEPTH} origin "$CI_COMMIT_TARGET_BRANCH"; then`,
                '    if ! CI_CHANGED_BASE="$(git merge-base HEAD FETCH_HEAD)"; then CI_CHANGED_BASE=""; fi',
                "  else",
                '    CI_CHANGED_BASE=""',
                "  fi",
                "  export CI_CHANGED_BASE",
              ]
            : stackBaseCommands(options.stack)),
          "fi",
        ]
      : mergeTrainBaseCommands(options.mergeTrainBase, "members")),
    // CI_CHANGED_BASE is empty before the first green main build. Keep the
    // full Turbo build, but compare coverage with a real predecessor instead
    // of the just-fetched origin/main, which may already equal HEAD.
    'if [ -n "$CI_CHANGED_BASE" ]; then',
    '  export TURBO_SCM_BASE="$CI_CHANGED_BASE" TASKNOTES_COVERAGE_BASE="$CI_CHANGED_BASE"',
    'elif [ "$CI_PIPELINE_EVENT" = "pull_request" ] || [ "$CI_PIPELINE_EVENT" = "pull_request_metadata" ]; then',
    '  export TASKNOTES_COVERAGE_BASE="origin/$CI_REPO_DEFAULT_BRANCH"',
    "else",
    // A frozen manual canary can remain shallow even after fetching main:
    // its head may have been squashed rather than merged into that branch.
    '  git fetch --no-tags --depth=2 origin "$CI_COMMIT_SHA"',
    // Keep assignment separate so export cannot mask a failed rev-parse.
    '  TASKNOTES_COVERAGE_BASE="$(git rev-parse --verify HEAD^)"',
    "  export TASKNOTES_COVERAGE_BASE",
    "fi",
    // CI is the cross-machine cache producer and consumer; developer shells
    // stay local-only to avoid large transfers over weak links. The local
    // cache would live in this workflow's fresh workspace and nothing reads it
    // back -- verify is one Turbo run -- so writing it only costs disk writes.
    // The credentialless form has no remote; its read-only local source is
    // always empty, so it runs every task without archiving any output.
    options.remoteCache
      ? 'export TURBO_CACHE="remote:rw"'
      : 'export TURBO_CACHE="local:r"',
    "bun --no-install run verify -- --filter='!sjer.red' --filter='!@shepherdjerred/resume' --filter='!@shepherdjerred/glitter-boys' --filter='!@shepherdjerred/glitter-boys-launcher' --output-logs=errors-only --summarize",
    "bun --no-install packages/homelab/src/cdk8s/scripts/generate-caddyfile.ts caddyfile.generated",
    // The image lane smoke-tests Caddy against this. It travels as a JSON
    // string because each Woodpecker workflow gets its own workspace.
  ];
  if (options.publishHandoff) {
    commands.push(
      "jq -Rs . < caddyfile.generated | bun --no-install scripts/ci/write-ci-handoff.ts caddyfile",
    );
  }
  return options.publishHandoff
    ? diagnosticCommands("verify", commands)
    : commands;
}

export type PipelineInputs = {
  readonly stack?: StackVerification | undefined;
  readonly mergeTrainBase?: string | undefined;
  readonly deliveryPublication?: boolean;
  readonly images: CiImages;
  /**
   * Newest commit on the default branch whose pipeline succeeded, or undefined
   * when the branch has never gone green.
   */
  readonly changedBase: string | undefined;
  /** Last successful verify workflow, even if a later release lane failed. */
  readonly verifyBase?: string | undefined;
  /** All browser partitions succeeded on this earlier main push. */
  readonly browserBase?: string | undefined;
  /**
   * Newest commit with successful image publication and pin handoffs. Stricter than
   * `changedBase`, and undefined when no recent build qualifies.
   */
  readonly imageReleaseBase?: string | undefined;
  /** Handoff coordinates belonging to exactly that image-release commit. */
  readonly imageReleasePipeline?: number | undefined;
  /**
   * Resource tier for the `verify` step. Defaults to worst-case
   * `TURBO_VERIFY_TIER` so `main`, heavy/shared PRs, and `dump-steps.ts`
   * always reserve the full graph tier unless narrowed explicitly.
   */
  readonly verifyResources?: ResourceTier;
  /**
   * Stop train verification on the first failed Turbo task so the train can
   * split or return a single PR to its owner for repair.
   */
  readonly verifyFailFast?: boolean;
  /** Verify covers every root gate. A single trusted PR needs no attribution. */
  readonly trustedSinglePrTrain?: boolean;
  /** Enables partition-scoped Playwright gates on `merge-train/*` (EXP-214). */
  readonly mergeTrainBrowserGateEnabled?: boolean;
  /** Enables affected non-push Docker/AOT smoke builds on `merge-train/*` (EXP-214). */
  readonly mergeTrainImageSmokeEnabled?: boolean;
};

function mergeTrainExtraSteps(
  images: CiImages,
  options: {
    readonly mergeTrainBase: string | undefined;
    readonly trustedSinglePrTrain: boolean;
    readonly mergeTrainImageSmokeEnabled: boolean;
  },
): CiStep[] {
  const { mergeTrainBase, trustedSinglePrTrain, mergeTrainImageSmokeEnabled } =
    options;
  if (mergeTrainBase === undefined) return [];
  return [
    ...(trustedSinglePrTrain ? [] : [trainGatesStep(images, mergeTrainBase)]),
    ...(mergeTrainImageSmokeEnabled
      ? [trainImageSmokeStep(images, mergeTrainBase)]
      : []),
  ];
}

export function buildPipelineSteps({
  stack,
  mergeTrainBase,
  deliveryPublication = false,
  images,
  changedBase = "",
  verifyBase = changedBase,
  browserBase,
  imageReleaseBase = "",
  imageReleasePipeline,
  verifyResources = TURBO_VERIFY_TIER,
  verifyFailFast = false,
  trustedSinglePrTrain = false,
  mergeTrainBrowserGateEnabled = false,
  mergeTrainImageSmokeEnabled = false,
}: PipelineInputs): CiStep[] {
  const sharedEnvironment = {
    CI_CHANGED_BASE: changedBase,
    CI_LAST_IMAGE_RELEASE_COMMIT: imageReleaseBase,
    CI_LAST_IMAGE_RELEASE_PIPELINE: imageReleasePipeline?.toString() ?? "",
  };

  const steps: CiStep[] = [
    {
      key: "verify",
      label: "verify",
      image: images.base,
      commands: verifyCommands({
        remoteCache: true,
        publishHandoff: true,
        stack,
        mergeTrainBase,
      }),
      environment: {
        ...sharedEnvironment,
        ...TURBO_REMOTE_CACHE_ENVIRONMENT,
        // The Storm's Gradle builds (~30 plugin modules) dominate verify when
        // their Turbo task misses; the node returns unchanged modules' outputs.
        ...GRADLE_BUILD_CACHE_ENVIRONMENT,
        ...SCCACHE_WEBDAV_ENVIRONMENT,
        ...TEST_ENGINE_INGEST_ENVIRONMENT,
        CI_CHANGED_BASE: verifyBase,
        ...(verifyFailFast ? { CI_VERIFY_FAIL_FAST: "1" } : {}),
      },
      // A first run in a new trust domain must rebuild every cache entry rather
      // than accepting unsigned output from the former shared cache. Keep the
      // exhaustive gate viable when that cold rebuild takes longer than the
      // normal warm-cache path.
      timeoutMinutes: 60,
      resources: verifyResources,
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
      volumes: [BUN_CACHE, BUN_CACHE_CONTROL, UV_CACHE],
    },
    ...scannerSteps(images),
    ...alertDashboardSteps(images),
    ...resumeSteps(images),
    ...tofuValidationSteps(images),
    ...tofuArchiveSteps(images),
    ...npmPackageArchiveSteps(images),
    ...playwrightSteps(images, changedBase, mergeTrainBase === undefined, {
      stack,
      mergeTrainBase,
      browserBase,
      partitioned: true,
      mergeTrainBrowserGateEnabled,
    }),
    ...catalogReconcileSteps(images),
    ...artifactPublicationSteps(images, sharedEnvironment),
    ...deliveryPublicationSteps(images, deliveryPublication, true),
    ...ciImageSteps(images),
    ...scoutSteps(images),
    ...scoutDesignAuditPullRequestSteps(images),
    ...siteSteps(images, BROWSER_WORKFLOWS, deliveryPublication),
    // Native lanes are paused until the Mac agent runs in the GUI audit
    // session. The lane definitions stay in macos.ts for restoration.
    // The native PMS lane (lanes/media-pms.ts) is not part of CI. Filename
    // editions need a Plex Pass server admin, and the disposable server is
    // deliberately unclaimed, so the lane cannot pass here (AI-375). Operators
    // run it through reproduction/pms-runner.
    ...prGateSteps(images),
    ...mergeTrainExtraSteps(images, {
      mergeTrainBase,
      trustedSinglePrTrain,
      mergeTrainImageSmokeEnabled,
    }),
  ];

  // Each workflow has its own container and environment. The in-step
  // ci-changed selectors must receive the same last-green base as the graph
  // selector; otherwise they fail open and publish, deploy, or rebuild on
  // every main push. Verify may override it with its newer successful base.
  return steps.map((step) => withLaneEnvironment(step, changedBase));
}

/** Give a lane the shared caches and the graph selector's changed base. */
export function withLaneEnvironment(step: CiStep, changedBase: string): CiStep {
  return withSharedToolCaches(
    withSharedBunCache({
      ...step,
      environment: {
        CI_CHANGED_BASE: changedBase,
        ...step.environment,
      },
    }),
  );
}

/**
 * Useful CI for hosted dependency automation before an owner approves the
 * exact head. It deliberately has no secret grants, shared writable volumes,
 * service daemons, artifact handoff, or remote cache.
 */
export function credentiallessHostedAutomationSteps(
  images: CiImages,
  mergeTrainBase?: string,
): CiStep[] {
  const verify: CiStep = {
    key: "verify",
    label: "verify (credentialless)",
    image: images.base,
    commands: verifyCommands({
      remoteCache: false,
      publishHandoff: false,
      mergeTrainBase,
    }),
    environment: { CI_CHANGED_BASE: mergeTrainBase ?? "" },
    // Hosted automation deliberately has no remote cache credentials, so this
    // is always the cold-cache form of the exhaustive verify gate.
    timeoutMinutes: 60,
    resources: TURBO_VERIFY_TIER,
    events: ["pull_request"],
  };
  return [verify, ...scannerSteps(images, { isolated: true })];
}
