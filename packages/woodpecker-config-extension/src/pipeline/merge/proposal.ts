import { reportRepeatingFailure } from "@shepherdjerred/bugsink-config/server";
import type { Context } from "hono";
import type { AppOptions } from "#src/app-options.ts";
import type { Pipeline } from "#src/schemas.ts";
import {
  requiresPrHeadApproval,
  type ActorClass,
  type AuthorizationResult,
} from "#src/authorization.ts";
import { isPrVerificationEvent, prStatusEvent } from "#src/pr-event.ts";
import type { CiStep } from "#src/pipeline/model.ts";
import { completionStep } from "#src/pipeline/completion.ts";
import { stackReceipt } from "#src/pipeline/merge/stack.ts";
import type { CiImages } from "#src/images.ts";
import {
  cacheTrustDomain,
  type CacheTrustDomain,
} from "#src/pipeline/cache-trust-domain.ts";
import {
  MergeTrainRejectedError,
  StackSelectionRejectedError,
  StackSelectionSupersededError,
} from "#src/errors.ts";
import { parsePullRequestNumber } from "#src/github-approval.ts";
import type { StackSelection } from "#src/github-stack.ts";
import type { MergeTrainSelection } from "#src/merge-train.ts";
import {
  isMergeTrainRef,
  isMergeTrainStagingRef,
} from "#src/pipeline/merge/train-ref.ts";
import type { CompareChangedFiles } from "#src/github-compare.ts";

async function needsCredentiallessPrVerification(
  actorClass: ActorClass,
  pipeline: Pipeline,
  approvalCheck: AppOptions["automationHeadApproved"],
): Promise<boolean> {
  if (!requiresPrHeadApproval(pipeline, actorClass)) return false;
  try {
    return (await approvalCheck?.(pipeline)) !== true;
  } catch (error) {
    reportRepeatingFailure("head_approval_lookup_failed", error, {
      operation: "head-approval-lookup",
      upstream: "github",
      pipeline: pipeline.number,
    });
    return true;
  }
}

async function resolveChangedFiles({
  pipeline,
  repoName,
  defaultBranch,
  changedBase,
  compare,
}: {
  pipeline: Pipeline;
  repoName: string;
  defaultBranch: string;
  changedBase: string | undefined;
  compare: CompareChangedFiles;
}): Promise<readonly string[] | undefined> {
  if (pipeline.event !== "push" || pipeline.branch !== defaultBranch) {
    return pipeline.changed_files;
  }
  return changedBase === undefined
    ? undefined
    : compare(`shepherdjerred/${repoName}`, changedBase, pipeline.commit);
}

function shouldResolveStack(
  proposal: boolean,
  credentiallessHead: boolean,
  pipeline: Pipeline,
  defaultBranch: string,
): boolean {
  return (
    proposal &&
    !credentiallessHead &&
    pipeline.branch !== defaultBranch &&
    parsePullRequestNumber(pipeline) !== undefined
  );
}

async function pipelineAccess(
  pipeline: Pipeline,
  defaultBranch: string,
  authorization: Extract<AuthorizationResult, { allowed: true }>,
  options: AppOptions,
) {
  if (pipeline.event === "push" && isMergeTrainRef(pipeline)) {
    const mergeTrain = await options.mergeTrainSelection?.(pipeline);
    if (mergeTrain === undefined) {
      throw new MergeTrainRejectedError("merge-train selection is unavailable");
    }
    const credentialless = mergeTrain.credentialless;
    const trustDomain: CacheTrustDomain =
      credentialless || mergeTrain.isolatedCache ? "pull-request" : "trusted";
    return { credentialless, trustDomain, stack: undefined, mergeTrain };
  }
  const proposal = isPrVerificationEvent(pipeline);
  const credentiallessHead = await needsCredentiallessPrVerification(
    authorization.actorClass,
    pipeline,
    options.automationHeadApproved,
  );
  const stack = shouldResolveStack(
    proposal,
    credentiallessHead,
    pipeline,
    defaultBranch,
  )
    ? await options.stackSelection?.(pipeline)
    : undefined;
  const credentialless = credentiallessHead || stack?.credentialless === true;
  const trustDomain: CacheTrustDomain =
    stack?.isolatedCache === true
      ? "pull-request"
      : cacheTrustDomain({ proposal, credentialless, authorization, pipeline });
  return { credentialless, trustDomain, stack, mergeTrain: undefined };
}

export async function resolveAccessOrReject(
  context: Context,
  options: AppOptions,
  request: {
    readonly repo: { readonly name: string; readonly default_branch: string };
    readonly pipeline: Pipeline;
    readonly authorization: Extract<AuthorizationResult, { allowed: true }>;
  },
): Promise<Response | Awaited<ReturnType<typeof pipelineAccess>>> {
  const { repo, pipeline, authorization } = request;
  if (pipeline.event === "push" && isMergeTrainStagingRef(pipeline)) {
    return context.json({ configs: [] });
  }
  if (
    pipeline.event === "push" &&
    isMergeTrainRef(pipeline) &&
    options.mergeTrainSelection === undefined
  ) {
    return context.json(
      { error: "merge-train verification is not configured" },
      403,
    );
  }
  try {
    return await pipelineAccess(
      pipeline,
      repo.default_branch,
      authorization,
      options,
    );
  } catch (error) {
    if (error instanceof StackSelectionSupersededError) {
      console.warn(
        JSON.stringify({
          component: "ci-config-extension",
          event: "stack_selection_superseded",
          repo: repo.name,
          pipeline: pipeline.number,
          branch: pipeline.branch,
          commit: pipeline.commit,
          message: error.message,
        }),
      );
      return context.json({ configs: [] }, 200);
    }
    if (
      error instanceof MergeTrainRejectedError ||
      error instanceof StackSelectionRejectedError
    ) {
      console.warn(
        JSON.stringify({
          component: "ci-config-extension",
          event: "pipeline_rejected",
          repo: repo.name,
          pipeline: pipeline.number,
          error: error.name,
          message: error.message,
        }),
      );
      return context.json({ error: error.message }, 403);
    }
    throw error;
  }
}

async function browserProof(
  options: AppOptions,
  pipeline: Pipeline,
  repo: { id: number; default_branch: string },
): Promise<string | undefined> {
  if (
    pipeline.event !== "push" ||
    pipeline.from_fork ||
    pipeline.branch !== repo.default_branch ||
    pipeline.ref !== `refs/heads/${repo.default_branch}` ||
    pipeline.number < 1
  ) {
    return undefined;
  }
  try {
    return await options.browserBase?.(
      repo.id,
      repo.default_branch,
      pipeline.number,
      { commit: pipeline.commit, created: pipeline.created },
    );
  } catch (error) {
    reportRepeatingFailure("browser_base_lookup_failed", error, {
      operation: "browser-base-lookup",
      upstream: "woodpecker",
      pipeline: pipeline.number,
    });
    return undefined;
  }
}

export async function pipelineComparison(
  pipeline: Pipeline,
  repo: { id: number; name: string; default_branch: string },
  options: AppOptions,
  selection: {
    readonly stack?: StackSelection | undefined;
    readonly mergeTrain?: MergeTrainSelection | undefined;
  },
) {
  const { stack, mergeTrain } = selection;
  if (mergeTrain !== undefined) {
    return {
      changedFiles: mergeTrain.paths ?? [],
      unknownStackDiff: mergeTrain.paths === undefined,
      bases: {
        changedBase: mergeTrain.baseSha,
        verifyBase: mergeTrain.baseSha,
        mergeTrainBase: mergeTrain.baseSha,
      },
    };
  }
  if (stack?.verification !== undefined) {
    const verification = stack.verification;
    return {
      changedFiles: stack.paths ?? [],
      unknownStackDiff: stack.paths === undefined,
      bases: {
        changedBase: verification.base,
        verifyBase: verification.base,
        stack: verification,
      },
    };
  }
  const [changedBase, verifyBase, imageReleaseBase, browserBase] =
    await Promise.all([
      options.changedBase(repo.id, repo.default_branch),
      options.verifyBase(repo.id, repo.default_branch),
      options.imageReleaseBase(repo.id, repo.default_branch),
      browserProof(options, pipeline, repo),
    ]);
  const changedFiles = await resolveChangedFiles({
    pipeline,
    repoName: repo.name,
    defaultBranch: repo.default_branch,
    changedBase,
    compare: options.compareChangedFiles,
  });
  if (changedFiles === undefined)
    console.warn("could not establish complete main diff; selecting all lanes");
  return {
    changedFiles: changedFiles ?? [],
    unknownStackDiff: false,
    bases: {
      changedBase,
      verifyBase,
      browserBase,
      imageReleaseBase: imageReleaseBase?.commit,
      imageReleasePipeline: imageReleaseBase?.pipelineNumber,
    },
  };
}

export function withPrCompletion(
  steps: CiStep[],
  options: AppOptions,
  pipeline: Pipeline,
  input: {
    images: CiImages;
    stack: StackSelection | undefined;
    mergeTrain?: MergeTrainSelection | undefined;
  },
) {
  const { images, stack, mergeTrain } = input;
  if (mergeTrain !== undefined) {
    return [
      ...steps,
      completionStep(
        steps,
        options.trustedGateImage ?? images.base,
        options.trustedGateImage === undefined ? "/workspace" : "/app",
        "push",
      ),
    ];
  }
  if (!isPrVerificationEvent(pipeline)) return steps;
  const selected =
    stack?.verification === undefined
      ? steps
      : [
          ...steps,
          stackReceipt(
            stack.verification,
            options.trustedGateImage ?? images.base,
          ),
        ];
  return [
    ...selected,
    completionStep(
      selected,
      options.trustedGateImage ?? images.base,
      options.trustedGateImage === undefined ? "/workspace" : "/app",
      prStatusEvent(pipeline.event),
    ),
  ];
}
