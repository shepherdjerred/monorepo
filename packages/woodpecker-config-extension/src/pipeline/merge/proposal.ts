import type { AppOptions } from "#src/app.ts";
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
import type { StackSelection } from "#src/github-stack.ts";
import { changedFilesSince } from "#src/github-compare.ts";

async function needsCredentiallessPrVerification(
  actorClass: ActorClass,
  pipeline: Pipeline,
  approvalCheck: AppOptions["automationHeadApproved"],
): Promise<boolean> {
  if (!requiresPrHeadApproval(pipeline, actorClass)) return false;
  try {
    return (await approvalCheck?.(pipeline)) !== true;
  } catch (error) {
    console.warn("automation head approval lookup failed", error);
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
  compare: typeof changedFilesSince;
}): Promise<readonly string[] | undefined> {
  if (pipeline.event !== "push" || pipeline.branch !== defaultBranch) {
    return pipeline.changed_files;
  }
  return changedBase === undefined
    ? undefined
    : compare(`shepherdjerred/${repoName}`, changedBase, pipeline.commit);
}

export async function pipelineAccess(
  pipeline: Pipeline,
  defaultBranch: string,
  authorization: Extract<AuthorizationResult, { allowed: true }>,
  options: AppOptions,
) {
  const proposal = isPrVerificationEvent(pipeline);
  const credentiallessHead = await needsCredentiallessPrVerification(
    authorization.actorClass,
    pipeline,
    options.automationHeadApproved,
  );
  const stack =
    proposal && !credentiallessHead && pipeline.branch !== defaultBranch
      ? await options.stackSelection?.(pipeline)
      : undefined;
  const credentialless = credentiallessHead || stack?.credentialless === true;
  const trustDomain: CacheTrustDomain =
    stack?.isolatedCache === true
      ? "pull-request"
      : cacheTrustDomain({ proposal, credentialless, authorization, pipeline });
  return { credentialless, trustDomain, stack };
}

export async function pipelineComparison(
  pipeline: Pipeline,
  repo: { id: number; name: string; default_branch: string },
  options: AppOptions,
  stack: StackSelection | undefined,
) {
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
  const [changedBase, verifyBase, imageReleaseBase] = await Promise.all([
    options.changedBase(repo.id, repo.default_branch),
    options.verifyBase(repo.id, repo.default_branch),
    options.imageReleaseBase(repo.id, repo.default_branch),
  ]);
  const changedFiles = await resolveChangedFiles({
    pipeline,
    repoName: repo.name,
    defaultBranch: repo.default_branch,
    changedBase,
    compare: options.compareChangedFiles ?? changedFilesSince,
  });
  if (changedFiles === undefined)
    console.warn("could not establish complete main diff; selecting all lanes");
  return {
    changedFiles: changedFiles ?? [],
    unknownStackDiff: false,
    bases: {
      changedBase,
      verifyBase,
      imageReleaseBase: imageReleaseBase?.commit,
      imageReleasePipeline: imageReleaseBase?.pipelineNumber,
    },
  };
}

export function withPrCompletion(
  steps: CiStep[],
  options: AppOptions,
  pipeline: Pipeline,
  input: { images: CiImages; stack: StackSelection | undefined },
) {
  if (!isPrVerificationEvent(pipeline)) return steps;
  const { images, stack } = input;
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
