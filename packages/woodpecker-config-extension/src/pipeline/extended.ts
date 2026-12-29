import { z } from "zod";
import type { Pipeline } from "#src/schemas.ts";
import type { CiImages } from "#src/images.ts";
import { nightlyConcurrency } from "#src/pipeline/lanes/nightly-concurrency.ts";
import type { CiStep } from "#src/pipeline/model.ts";
import {
  BUN_CACHE,
  BUN_CACHE_CONTROL,
  UV_CACHE,
  withSharedBunCache,
  withSharedToolCaches,
} from "#src/pipeline/cache.ts";
import { noWorkStep } from "#src/pipeline/completion.ts";
import { diagnosticCommands } from "#src/pipeline/diagnostics.ts";
import {
  GRADLE_BUILD_CACHE_ENVIRONMENT,
  grantGradleBuildCache,
} from "#src/pipeline/gradle-build-cache.ts";
import {
  SCCACHE_WEBDAV_ENVIRONMENT,
  grantSccacheWebdav,
} from "#src/pipeline/sccache-webdav.ts";
import { GITHUB_DOWNLOAD, HANDOFF_KEYS } from "#src/pipeline/lanes/tofu.ts";
import { stormE2eSteps } from "#src/pipeline/lanes/storm-e2e.ts";
import { nightlyPlaywrightSteps } from "#src/pipeline/lanes/playwright.ts";
import { scoutDesignAuditNightlyStep } from "#src/pipeline/lanes/scout-design-audit.ts";
import { requestedSourcePipeline } from "#src/pipeline/maintenance.ts";
import { EXTENDED_SOURCE_VARIABLE } from "#src/checkout/declared.ts";
import { BROWSER_TIER, TURBO_VERIFY_TIER } from "#src/pipeline/tiers.ts";
import {
  TURBO_CACHE_TOKEN,
  TURBO_REMOTE_CACHE_ENVIRONMENT,
  signRemoteCacheSteps,
} from "#src/pipeline/turbo-cache.ts";
import {
  TEST_ENGINE_INGEST_ENVIRONMENT,
  TEST_ENGINE_INGEST_TOKEN,
} from "#src/pipeline/test-engine-ingest.ts";

/**
 * The extended test tier: suites that start PostgreSQL, the Temporal test
 * server, ffmpeg or a game server, or exceed a three-minute p50. They left
 * pull-request verification as a policy; a Temporal schedule runs them once a
 * night on the newest verified main commit through this manual lane, and the
 * workflow that dispatched the request reads the result. The Paper smoke
 * (`lanes/storm-e2e.ts`) is the second workflow of the same request: it also
 * left pull requests, and the pipeline is green only when every workflow but the
 * report-only Paper trial passes.
 */

/** Dispatcher-chosen identity of one request; echoed into the step's environment. */
export const EXTENDED_REQUEST_VARIABLE = "CI_EXTENDED_REQUEST";
export const EXTENDED_STEP_KEY = "verify-extended";
export const COVERAGE_STEP_KEY = "verify-coverage-nightly";
export const BROWSER_COVERAGE_STEP_KEY = "verify-browser-coverage-nightly";
export const EXTENDED_SUPERSEDED_KEY = "extended-superseded";

const Request = z.object({
  request: z.uuid(),
  source: z.string().regex(/^[a-f\d]{40}$/u),
});
export type ExtendedRequest = z.infer<typeof Request>;

export function isExtendedRequest(pipeline: Pipeline): boolean {
  return pipeline.variables[EXTENDED_REQUEST_VARIABLE] !== undefined;
}

/**
 * Exclusive signed owner manual request on the default branch. Like the
 * benchmark and maintenance routes it never falls through to release work,
 * and it refuses to share a pipeline with any of them.
 */
export function extendedRequest(
  pipeline: Pipeline,
  defaultBranch: string,
  owner: boolean,
): ExtendedRequest | undefined {
  if (!isExtendedRequest(pipeline)) return;
  if (
    !owner ||
    pipeline.event !== "manual" ||
    pipeline.branch !== defaultBranch ||
    pipeline.ref !== `refs/heads/${defaultBranch}` ||
    Object.keys(pipeline.variables).some(
      (key) =>
        key.startsWith("TOFU_PLATFORM_") ||
        key.startsWith("CI_MAINTENANCE_") ||
        key.startsWith("CI_BENCHMARK_") ||
        key.includes("CORPUS"),
    )
  )
    throw new Error(
      "Extended verification requires an exclusive owner manual request on the default branch",
    );
  return Request.parse({
    request: pipeline.variables[EXTENDED_REQUEST_VARIABLE],
    source: pipeline.variables[EXTENDED_SOURCE_VARIABLE],
  });
}

/** Run against the requested verified commit while it is still the verified one. */
export function extendedSourcePipeline(
  pipeline: Pipeline,
  verifiedMain: string | undefined,
): Pipeline {
  return requestedSourcePipeline(
    pipeline,
    EXTENDED_SOURCE_VARIABLE,
    verifiedMain,
  );
}

/**
 * A request whose source is no longer the verified main commit, or could not
 * be checked out in place of the tip, runs nothing: the dispatcher selects the
 * newly verified source on its next run rather than testing a moved target.
 */
export function extendedSupersededStep(image: string): CiStep {
  return {
    ...noWorkStep(image),
    key: EXTENDED_SUPERSEDED_KEY,
    label: "extended verification source superseded",
  };
}

function buildNightlyBaseStep(options: {
  readonly key: typeof EXTENDED_STEP_KEY | typeof COVERAGE_STEP_KEY;
  readonly label: string;
  readonly image: string;
  readonly turboCache: string;
  readonly script: "verify:extended" | "verify:coverage";
  readonly request: ExtendedRequest;
}): CiStep {
  return {
    key: options.key,
    label: options.label,
    image: options.image,
    commands: diagnosticCommands(options.key, [
      ". ci/scripts/toolchain.sh",
      "ci/scripts/bun-install.sh --frozen-lockfile",
      `export TURBO_CACHE="${options.turboCache}"`,
      `bun --no-install run ${options.script} -- --output-logs=errors-only --summarize`,
    ]),
    environment: {
      ...TURBO_REMOTE_CACHE_ENVIRONMENT,
      ...GRADLE_BUILD_CACHE_ENVIRONMENT,
      ...SCCACHE_WEBDAV_ENVIRONMENT,
      ...TEST_ENGINE_INGEST_ENVIRONMENT,
      CI_CHANGED_BASE: "",
      CI_COLLECT_COVERAGE: "1",
      [EXTENDED_REQUEST_VARIABLE]: options.request.request,
      [EXTENDED_SOURCE_VARIABLE]: options.request.source,
    },
    dependsOn: [],
    timeoutMinutes: 90,
    // Six extended runs peaked at 3.39 CPU over 90s and under 9.5 GiB.
    // Coverage averages above 8 CPU and needs the full reservation.
    resources:
      options.key === EXTENDED_STEP_KEY
        ? { ...TURBO_VERIFY_TIER, cpuRequest: "4", memoryRequest: "12Gi" }
        : TURBO_VERIFY_TIER,
    secrets: [
      GITHUB_DOWNLOAD,
      TURBO_CACHE_TOKEN,
      TEST_ENGINE_INGEST_TOKEN,
      ...HANDOFF_KEYS,
    ],
    volumes: [BUN_CACHE, BUN_CACHE_CONTROL, UV_CACHE],
    concurrency: nightlyConcurrency(options.key),
  };
}

/**
 * Generates the nightly extended-tier verification and 3-scope coverage
 * workflow steps in verify's trust domain. Diagnostics publish to the
 * build-scoped handoff bucket and Test Engine so per-suite timings and
 * coverage are retained for every nightly run. Four groups bound the number
 * of general PR slots in use before pod admission at the lowest priority.
 *
 * The Paper smoke is a separate workflow with its own services and
 * group distinct from extended verification. A failure names itself in the receipt
 * (`paper-smoke-nightly=failure`) without waiting on the 90-minute tier. The
 * gameplay and all-module Paper suites beside it are a report-only trial. The
 * Scout design audit (`lanes/scout-design-audit.ts`) is the same: a third
 * workflow in the `ci-playwright` image, because the extended tier's own image
 * has no browsers. So are the three browser workflows, which run every
 * Playwright and Vitest browser suite (`nightlyPlaywrightSteps`).
 */
export function extendedSteps(
  images: CiImages,
  request: ExtendedRequest,
): CiStep[] {
  // Extended tier runs every extended suite and collects extended-scope
  // coverage in the same single nightly run with zero duplicate execution.
  const step = buildNightlyBaseStep({
    key: EXTENDED_STEP_KEY,
    label: "verify (extended tier)",
    image: images.base,
    turboCache: "remote:rw",
    script: "verify:extended",
    request,
  });
  // Read-only remote cache reuses `^build` and `generate` artifacts while
  // running `test:ci` uncached with `CI_COLLECT_COVERAGE=1`.
  const coverageStep = buildNightlyBaseStep({
    key: COVERAGE_STEP_KEY,
    label: "verify (nightly coverage)",
    image: images.base,
    turboCache: "remote:r",
    script: "verify:coverage",
    request,
  });
  const browserCoverageStep: CiStep = {
    key: BROWSER_COVERAGE_STEP_KEY,
    label: "verify (nightly browser coverage)",
    image: images.playwright,
    commands: diagnosticCommands(BROWSER_COVERAGE_STEP_KEY, [
      "MISE_TOOLCHAIN_SCOPE=postgres . ci/scripts/toolchain.sh",
      "ci/scripts/bun-install.sh --frozen-lockfile",
      // Read-only remote cache: reuse `^build` and `generate` artifacts while
      // running all `test:browser` suites uncached with Istanbul coverage.
      'export TURBO_CACHE="remote:r"',
      "bun --no-install scripts/verify-browser-coverage.ts --output-logs=errors-only --summarize",
    ]),
    environment: {
      ...TURBO_REMOTE_CACHE_ENVIRONMENT,
      ...TEST_ENGINE_INGEST_ENVIRONMENT,
      CI_PLAYWRIGHT_IMAGE: images.playwright,
      CI_CHANGED_BASE: "",
      CI_COLLECT_COVERAGE: "1",
      [EXTENDED_REQUEST_VARIABLE]: request.request,
      [EXTENDED_SOURCE_VARIABLE]: request.source,
    },
    dependsOn: [],
    timeoutMinutes: 45,
    resources: BROWSER_TIER,
    secrets: [
      GITHUB_DOWNLOAD,
      TURBO_CACHE_TOKEN,
      TEST_ENGINE_INGEST_TOKEN,
      ...HANDOFF_KEYS,
    ],
    volumes: [BUN_CACHE, BUN_CACHE_CONTROL],
    concurrency: nightlyConcurrency(BROWSER_COVERAGE_STEP_KEY),
  };
  const verify = grantSccacheWebdav(
    grantGradleBuildCache(
      signRemoteCacheSteps(
        [withSharedToolCaches(withSharedBunCache(step))],
        "trusted",
      ),
      "trusted",
    ),
    "trusted",
  );
  const coverage = grantSccacheWebdav(
    grantGradleBuildCache(
      signRemoteCacheSteps(
        [withSharedToolCaches(withSharedBunCache(coverageStep))],
        "trusted",
      ),
      "trusted",
    ),
    "trusted",
  );
  const browserCoverage = signRemoteCacheSteps(
    [withSharedToolCaches(withSharedBunCache(browserCoverageStep))],
    "trusted",
  );
  const paper = stormE2eSteps(images).map((suite) =>
    withSharedToolCaches(withSharedBunCache({ ...suite, dependsOn: [] })),
  );
  const audit = withSharedToolCaches(
    withSharedBunCache(scoutDesignAuditNightlyStep(images)),
  );
  const browser = signRemoteCacheSteps(
    nightlyPlaywrightSteps(images).map((suite) =>
      withSharedToolCaches(withSharedBunCache(suite)),
    ),
    "trusted",
  );
  return [
    ...verify,
    ...paper,
    ...coverage,
    ...browserCoverage,
    audit,
    ...browser,
  ];
}
