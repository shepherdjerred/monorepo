import type { Context } from "hono";
import type { AppOptions } from "#src/app-options.ts";
import { resolveCiImages } from "#src/images.ts";
import type { StackSelection } from "#src/github-stack.ts";
import type { MergeTrainSelection } from "#src/merge-train.ts";
import { DISABLED_PERFORMANCE } from "#src/performance-config.ts";
import type { CacheTrustDomain } from "#src/pipeline/cache-trust-domain.ts";
import { emitWorkflows } from "#src/pipeline/emit.ts";
import { grantGradleBuildCache } from "#src/pipeline/gradle-build-cache.ts";
import { groupSmallChecks } from "#src/pipeline/group-small-checks.ts";
import { balanceTrainAudits } from "#src/pipeline/lanes/scout-design-audit.ts";
import {
  eligibleMaintenanceSteps,
  maintenanceSourcePipeline,
  separateMaintenance,
  type maintenanceMode,
} from "#src/pipeline/maintenance.ts";
import { pipelineComparison } from "#src/pipeline/merge/proposal.ts";
import type { CiStep, ResourceTier } from "#src/pipeline/model.ts";
import { performanceSteps } from "#src/pipeline/performance.ts";
import { routeSteps } from "#src/pipeline/routing.ts";
import { grantSccacheWebdav } from "#src/pipeline/sccache-webdav.ts";
import { isWorkEvent, selectSteps } from "#src/pipeline/select.ts";
import { cacheSourceSteps } from "#src/pipeline/source-cache.ts";
import { buildPipelineSteps } from "#src/pipeline/steps.ts";
import { verifyResourceTier } from "#src/pipeline/tiers.ts";
import { signRemoteCacheSteps } from "#src/pipeline/turbo-cache.ts";
import { isExtendedRequest } from "#src/pipeline/extended.ts";
import { isPrVerificationEvent } from "#src/pr-event.ts";
import type { Pipeline } from "#src/schemas.ts";

export async function pipelineEmitter(
  options: AppOptions,
  pipeline: Pipeline,
  defaultBranch: string,
  access: {
    readonly credentialless: boolean;
    readonly trustDomain: CacheTrustDomain;
    readonly mergeTrain?: MergeTrainSelection | undefined;
  },
) {
  const { credentialless, trustDomain } = access;
  const main =
    ["push", "manual"].includes(pipeline.event) &&
    pipeline.branch === defaultBranch;
  const context = {
    event:
      isPrVerificationEvent(pipeline) || access.mergeTrain !== undefined
        ? "pull_request"
        : pipeline.event,
    branch: pipeline.branch,
    defaultBranch,
    draft: pipeline.pr_draft,
    maintenance: pipeline.variables["CI_MAINTENANCE_KIND"] !== undefined,
    extended: isExtendedRequest(pipeline),
    changedFiles: pipeline.changed_files,
  };
  let enabled = false;
  let performance = DISABLED_PERFORMANCE;
  if (!credentialless && isWorkEvent(context)) {
    const sourceBranch =
      pipeline.refspec === ""
        ? pipeline.branch
        : pipeline.refspec.split(":")[0];
    if (sourceBranch === undefined || sourceBranch === "")
      throw new Error("Invalid source branch refspec");
    enabled = (await options.sourceCacheEnabled?.(sourceBranch)) === true;
    performance =
      (await options.performanceOptions?.(sourceBranch)) ??
      DISABLED_PERFORMANCE;
  }
  const identity = {
    commit: pipeline.commit,
    branch: pipeline.branch,
    linkUrl: pipeline.forge_url,
    event: pipeline.event,
  };
  const emit = (steps: readonly CiStep[]) =>
    emitWorkflows(
      routeSteps(
        performanceSteps(
          cacheSourceSteps(steps, {
            enabled,
            credentialless,
            trustDomain,
            main,
            mainPush:
              main &&
              context.event === "push" &&
              !context.maintenance &&
              !context.extended,
            mergeTrain: access.mergeTrain !== undefined,
            image: options.trustedGateImage,
          }),
          performance,
          credentialless,
        ),
        {
          ...context,
          mergeTrain: access.mergeTrain !== undefined && !credentialless,
          ramWorkspace: performance.ramWorkspace,
        },
        options.trustedGateImage,
      ),
      identity,
    );
  return Object.assign(emit, { performance, sourceCache: enabled });
}

export async function sourcePinnedEmitter(
  pipeline: Pipeline,
  candidate: Pipeline,
  build: (target: Pipeline) => ReturnType<typeof pipelineEmitter>,
) {
  if (candidate !== pipeline) {
    const emit = await build(candidate);
    if (emit.sourceCache) return { target: candidate, emit };
  }
  return { target: pipeline, emit: await build(pipeline) };
}

export async function maintenancePipelineResponse(
  context: Context,
  options: AppOptions,
  input: {
    repo: { id: number; default_branch: string };
    pipeline: Pipeline;
    kind: NonNullable<
      Awaited<ReturnType<typeof maintenanceMode>> extends { kind?: infer K }
        ? K
        : never
    >;
    access: {
      readonly credentialless: boolean;
      readonly trustDomain: CacheTrustDomain;
      readonly mergeTrain?: MergeTrainSelection | undefined;
    };
  },
) {
  const { repo, pipeline, kind, access } = input;
  let verified: Promise<string | undefined> | undefined;
  const verifiedMain = () =>
    (verified ??= options.changedBase(repo.id, repo.default_branch));
  const source = pipeline.variables["CI_MAINTENANCE_SOURCE"];
  const { target, emit } = await sourcePinnedEmitter(
    pipeline,
    source === undefined || source === pipeline.commit
      ? pipeline
      : maintenanceSourcePipeline(pipeline, await verifiedMain()),
    (selected) =>
      pipelineEmitter(options, selected, repo.default_branch, access),
  );
  const images = await resolveCiImages(target.commit, options.imageFetcher);
  return context.json({
    configs: emit(
      await eligibleMaintenanceSteps(images, kind, target, verifiedMain),
    ),
  });
}

/**
 * Main pushes usually reuse the train's cache. Across 81 pushes the median
 * lifetime average was 2.5 CPU and p90 was 4.2, versus 6.9 and 9.7 on trains.
 * Keep room for a cold graph, including all hard limits and tmpfs headroom.
 * Primary and Apps averaged a median 1.9 and 1.3 CPU. Media stays at 3.
 */
function mainPushResources({
  key,
  resources,
}: Pick<CiStep, "key" | "resources">): ResourceTier {
  if (key === "verify") {
    return { ...resources, cpuRequest: "5", memoryRequest: "16Gi" };
  }
  if (key === "playwright-e2e" || key === "playwright-apps-e2e") {
    return { ...resources, cpuRequest: "2500m" };
  }
  return resources;
}

async function resolveMergeTrainGates(
  enabled: boolean,
  gates: {
    readonly browser?: (() => Promise<boolean>) | undefined;
    readonly imageSmoke?: (() => Promise<boolean>) | undefined;
  },
): Promise<{
  readonly mergeTrainBrowserGateEnabled: boolean;
  readonly mergeTrainImageSmokeEnabled: boolean;
}> {
  if (!enabled) {
    return {
      mergeTrainBrowserGateEnabled: false,
      mergeTrainImageSmokeEnabled: false,
    };
  }
  const [mergeTrainBrowserGateEnabled, mergeTrainImageSmokeEnabled] =
    await Promise.all([
      gates.browser?.() ?? Promise.resolve(false),
      gates.imageSmoke?.() ?? Promise.resolve(false),
    ]);
  return { mergeTrainBrowserGateEnabled, mergeTrainImageSmokeEnabled };
}

export async function resolveSelectedPipelineSteps(
  options: AppOptions,
  input: {
    repo: { id: number; name: string; default_branch: string };
    pipeline: Pipeline;
    images: Awaited<ReturnType<typeof resolveCiImages>>;
    emit: Awaited<ReturnType<typeof pipelineEmitter>>;
    access: {
      readonly credentialless: boolean;
      readonly trustDomain: CacheTrustDomain;
      readonly stack?: StackSelection | undefined;
      readonly mergeTrain?: MergeTrainSelection | undefined;
    };
    selectionContext: {
      event: string;
      branch: string;
      defaultBranch: string;
      changedFiles: readonly string[];
    };
    verification: boolean;
    separateMaintenanceEnabled: boolean;
    publishDelivery: (branch: string) => Promise<boolean>;
    mergeTrainBrowserGateEnabled?: () => Promise<boolean>;
    mergeTrainImageSmokeEnabled?: () => Promise<boolean>;
  },
) {
  const {
    repo,
    pipeline,
    images,
    emit,
    access,
    selectionContext,
    verification,
    separateMaintenanceEnabled,
    publishDelivery,
    mergeTrainBrowserGateEnabled,
    mergeTrainImageSmokeEnabled,
  } = input;
  const { trustDomain, credentialless, mergeTrain } = access;
  const mainPush =
    pipeline.event === "push" &&
    pipeline.branch === repo.default_branch &&
    mergeTrain === undefined &&
    !credentialless &&
    trustDomain === "trusted";
  const { changedFiles, unknownStackDiff, bases } = await pipelineComparison(
    pipeline,
    repo,
    options,
    { stack: access.stack, mergeTrain },
  );
  const trainGates = await resolveMergeTrainGates(
    mergeTrain !== undefined && !credentialless,
    {
      browser: mergeTrainBrowserGateEnabled,
      imageSmoke: mergeTrainImageSmokeEnabled,
    },
  );
  const steps = buildPipelineSteps({
    images,
    deliveryPublication:
      mergeTrain === undefined ? await publishDelivery(pipeline.branch) : false,
    ...bases,
    verifyResources: verifyResourceTier(selectionContext.event, changedFiles),
    verifyFailFast: mergeTrain !== undefined,
    trustedSinglePrTrain:
      trustDomain === "trusted" &&
      !credentialless &&
      mergeTrain?.members.length === 1,
    ...trainGates,
  }).map((step) => ({
    ...step,
    resources: mainPush ? mainPushResources(step) : step.resources,
    environment: { ...step.environment, CI_REPO_ID: String(repo.id) },
  }));
  const selected = selectSteps(
    separateMaintenanceEnabled ? separateMaintenance(steps) : steps,
    { ...selectionContext, changedFiles, unknownStackDiff },
  );
  const trainAudits =
    mergeTrain !== undefined && trustDomain === "trusted" && !credentialless
      ? balanceTrainAudits(selected)
      : selected;
  return groupSmallChecks(
    grantSccacheWebdav(
      grantGradleBuildCache(
        signRemoteCacheSteps(trainAudits, trustDomain),
        trustDomain,
      ),
      trustDomain,
    ),
    emit.performance.grouping,
    verification,
    credentialless,
  );
}
