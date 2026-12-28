import type { KeyObject } from "node:crypto";
import * as Sentry from "@sentry/bun";
import { initServerTracing } from "@shepherdjerred/bugsink-config/otel";
import {
  reportingOptionsFromEnv,
  reportRepeatingFailure,
  reportServerError,
} from "@shepherdjerred/bugsink-config/server";
import { createApp } from "#src/app.ts";
import { fetchPublicKey } from "#src/signature.ts";
import { createMainCompare } from "#src/github-compare.ts";
import { createRawFetcher } from "#src/images.ts";
import { BROWSER_WORKFLOWS } from "#src/pipeline/lanes/playwright.ts";
import {
  lastCommitWithSuccessfulWorkflows,
  lastPipelineWithSuccessfulWorkflows,
  lastSuccessfulCommit,
  shareBrowserProof,
} from "#src/woodpecker-api.ts";
import { hasExactHeadApproval } from "#src/github-approval.ts";
import { stackSelection } from "#src/github-stack.ts";
import { mergeTrainSelection } from "#src/merge-train.ts";
import { cancelSupersededPr } from "#src/superseded-pr.ts";
import { cancelSupersededMain } from "#src/supersede/superseded-main.ts";
import { cancelSupersededTrain } from "#src/supersede/superseded-train.ts";
import { isMainPushSuperseded } from "#src/supersede/clients.ts";
import { supersedeMainEnabled } from "#src/supersede/supersede-main-config.ts";
import { initFeatureFlags } from "@shepherdjerred/feature-flags";
import { sourceCacheConfig } from "#src/checkout/config.ts";
import { maintenanceConfig } from "#src/maintenance-config.ts";
import { extendedVerifyConfig } from "#src/extended-config.ts";
import {
  mergeTrainFirstEnabled,
  performanceConfig,
} from "#src/performance-config.ts";
import { deliveryPublicationEnabled } from "#src/delivery-config.ts";
import { requireGateImage } from "#src/gate-image.ts";

const tracing = initServerTracing({
  serviceName: "woodpecker-config-extension",
});
const shutdownTracingAndExit = async (): Promise<void> => {
  await tracing.shutdown();
  process.exit(0);
};
process.on("SIGTERM", () => void shutdownTracingAndExit());
process.on("SIGINT", () => void shutdownTracingAndExit());

Sentry.init(
  reportingOptionsFromEnv(Bun.env, Bun.env.NODE_ENV ?? "development"),
);

function requireEnv(name: string): string {
  const value = Bun.env[name];
  if (value === undefined || value === "") {
    throw new Error(`Missing required environment variable ${name}`);
  }
  return value;
}

// WOODPECKER_URL, not WOODPECKER_SERVER: upstream gives that name two
// meanings (the CLI's HTTP address, the agent's gRPC endpoint), so this
// repository keeps the HTTP origin under a name with exactly one.
const serverUrl = requireEnv("WOODPECKER_URL");
const repoSlug = requireEnv("CI_REPO_SLUG");
const apiToken = requireEnv("WOODPECKER_API_TOKEN");
const approvalReadToken = requireEnv("GITHUB_APPROVAL_READ_TOKEN");
const port = Number(Bun.env["PORT"] ?? "3000");
const trustedGateImage = requireGateImage(requireEnv("CI_GATE_IMAGE"));

/**
 * Cache the signing key, but never cache a failure.
 *
 * The key is stable for the life of a Woodpecker instance. Memoizing a
 * rejected fetch would leave the extension permanently unable to verify
 * anything after one transient blip, so only a resolved promise is kept.
 */
let cachedKey: KeyObject | undefined;
async function publicKey(): Promise<KeyObject> {
  if (cachedKey !== undefined) return cachedKey;
  const key = await fetchPublicKey(serverUrl);
  cachedKey = key;
  return key;
}

await initFeatureFlags({
  onInitializationFailure: () => {
    console.warn("CI rollout flags unavailable");
  },
});
const app = createApp({
  reportError: reportServerError,
  deliveryPublicationEnabled,
  performanceOptions: performanceConfig,
  maintenanceEnabled: async (manual) => {
    const result = await maintenanceConfig(manual);
    return result.value;
  },
  extendedVerifyEnabled: async () => {
    const result = await extendedVerifyConfig();
    return result.value;
  },
  mergeTrainFirstEnabled,
  sourceCacheEnabled: async (branch) => {
    const config = await sourceCacheConfig(branch);
    return config.value;
  },
  cancelSupersededPr: (repoId, pipeline) =>
    cancelSupersededPr(repoId, pipeline, {
      baseUrl: serverUrl,
      token: apiToken,
    }),
  cancelSupersededTrain: (repoId, pipeline) =>
    cancelSupersededTrain(repoId, pipeline, {
      baseUrl: serverUrl,
      token: apiToken,
    }),
  supersedeMainEnabled,
  mainSupersededBy: (pipeline, defaultBranch) =>
    isMainPushSuperseded(
      { repo: repoSlug, token: approvalReadToken },
      pipeline,
      defaultBranch,
    ),
  cancelSupersededMain: (repoId, pipeline, defaultBranch) => {
    const baseInput = {
      repoId,
      defaultBranch,
      current: pipeline,
      woodpecker: { baseUrl: serverUrl, token: apiToken },
      github: { repo: repoSlug, token: approvalReadToken },
    };
    return cancelSupersededMain({
      ...baseInput,
      // Woodpecker compiles 18 main YAML workflows in ~15-18s (status="created")
      // before transitioning to "pending"/"running". If a recent (<120s) sibling
      // was still compiling during this webhook, run one bounded follow-up pass.
      onRecentCreated: () => {
        const timer = setTimeout(() => {
          void (async () => {
            try {
              await cancelSupersededMain(baseInput);
            } catch (error) {
              reportRepeatingFailure(
                "main_supersession_follow_up_failed",
                error,
                { operation: "supersede-main-follow-up", repoId },
              );
            }
          })();
        }, 20_000);
        timer.unref();
      },
    });
  },
  trustedGateImage,
  publicKey,
  imageFetcher: createRawFetcher(repoSlug),
  stackSelection: (pipeline) => stackSelection(pipeline, approvalReadToken),
  mergeTrainSelection: (pipeline) =>
    mergeTrainSelection(pipeline, approvalReadToken),
  compareChangedFiles: createMainCompare(approvalReadToken),
  changedBase: (repoId, branch) =>
    lastSuccessfulCommit(repoId, branch, {
      baseUrl: serverUrl,
      token: apiToken,
    }),
  verifyBase: (repoId, branch) =>
    lastCommitWithSuccessfulWorkflows(repoId, branch, ["verify"], {
      baseUrl: serverUrl,
      token: apiToken,
    }),
  browserBase: shareBrowserProof((repoId, branch, before) =>
    lastCommitWithSuccessfulWorkflows(repoId, branch, BROWSER_WORKFLOWS, {
      baseUrl: serverUrl,
      token: apiToken,
      verifiedPushBefore: before,
      scanLimit: 5,
      // One deadline for the whole optional scan. Leave /ciconfig time for
      // the required release comparison even if Woodpecker is slow.
      signal: AbortSignal.timeout(2000),
    }),
  ),
  // Retain immutable build inputs only from a fully successful producer pipeline.
  imageReleaseBase: (repoId, branch) =>
    lastPipelineWithSuccessfulWorkflows(
      repoId,
      branch,
      ["images", "helm-push"],
      { baseUrl: serverUrl, token: apiToken, requirePipelineSuccess: true },
    ),
  automationHeadApproved: (pipeline) =>
    hasExactHeadApproval(pipeline, {
      repo: repoSlug,
      token: approvalReadToken,
      reviewer: "shepherdjerred",
    }),
});

export default { port, fetch: app.fetch };
