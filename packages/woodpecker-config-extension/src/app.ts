import { Hono, type Context } from "hono";
import type { KeyObject } from "node:crypto";
import { ConfigExtensionRequestSchema, type Pipeline } from "#src/schemas.ts";
import { authorizePipeline, TRUSTED_ACTORS } from "#src/authorization.ts";
import { verifySignedRequest } from "#src/signature.ts";
import { isWorkEvent } from "#src/pipeline/select.ts";
import {
  resolveAccessOrReject,
  withPrCompletion,
} from "#src/pipeline/merge/proposal.ts";
import { resolveCiImages, type ImageFetcher } from "#src/images.ts";
import type { changedFilesSince } from "#src/github-compare.ts";
import type { StackSelection } from "#src/github-stack.ts";
import type { MergeTrainSelection } from "#src/merge-train.ts";
import { isDraftPrEvent, isPrVerificationEvent } from "#src/pr-event.ts";
import { limitedPrSteps } from "#src/pipeline/draft.ts";
import { maintenanceMode } from "#src/pipeline/maintenance.ts";
import type { SuccessfulWorkflowPipeline } from "#src/woodpecker-api.ts";
import { benchmarkResponse } from "#src/pipeline/benchmark-response.ts";
import {
  extendedRequest,
  extendedSourcePipeline,
  extendedSteps,
  extendedSupersededStep,
  isExtendedRequest,
  type ExtendedRequest,
} from "#src/pipeline/extended.ts";
import type { PerformanceOptions } from "#src/performance-config.ts";
import { cleanupSupersededPr } from "#src/superseded-pr.ts";
import { cleanupSupersededMain } from "#src/supersede/superseded-main.ts";
import { cleanupSupersededTrain } from "#src/supersede/superseded-train.ts";
import { parseSignedPayload, registerErrorBoundary } from "#src/errors.ts";
import {
  maintenancePipelineResponse,
  pipelineEmitter,
  resolveSelectedPipelineSteps,
  sourcePinnedEmitter,
} from "#src/app-pipeline.ts";

export type AppOptions = {
  readonly reportError?: ((error: unknown) => void) | undefined;
  readonly deliveryPublicationEnabled?: (branch: string) => Promise<boolean>;
  readonly maintenanceEnabled?: (manual: boolean) => Promise<boolean>;
  /** Admits the owner's manual `CI_EXTENDED_REQUEST` pipeline; off by default. */
  readonly extendedVerifyEnabled?: () => Promise<boolean>;
  /** Skips heavy per-PR verification for trusted ready PRs when Merge-Train-First is enabled. */
  readonly mergeTrainFirstEnabled?: () => Promise<boolean>;
  readonly sourceCacheEnabled?: (branch: string) => Promise<boolean>;
  readonly performanceOptions?: (branch: string) => Promise<PerformanceOptions>;
  readonly trustedGateImage?: string;
  /** Resolves Woodpecker's signing key; the caller caches it. */
  readonly publicKey: () => Promise<KeyObject>;
  /** Reads a committed file at a given commit. */
  readonly imageFetcher: ImageFetcher;
  /** Resolves the newest green commit on a branch. */
  readonly changedBase: (
    repoId: number,
    branch: string,
  ) => Promise<string | undefined>;
  readonly verifyBase: (
    repoId: number,
    branch: string,
  ) => Promise<string | undefined>;
  /**
   * Resolves the newest pipeline with successful image and pin handoffs. Its
   * commit scopes builds; its number addresses pins not yet merged into main.
   */
  readonly imageReleaseBase: (
    repoId: number,
    branch: string,
  ) => Promise<SuccessfulWorkflowPipeline | undefined>;
  readonly compareChangedFiles?: typeof changedFilesSince;
  readonly stackSelection?: (
    pipeline: Pipeline,
  ) => Promise<StackSelection | undefined>;
  /** Verifies a merge-train push commit and its open member PRs. */
  readonly mergeTrainSelection?: (
    pipeline: Pipeline,
  ) => Promise<MergeTrainSelection | undefined>;
  /** Checks an exact automation proposal head against forge review state. */
  readonly automationHeadApproved?: (pipeline: Pipeline) => Promise<boolean>;
  /** Best-effort capacity cleanup; never substitutes for current-head gates. */
  readonly cancelSupersededPr?: (
    repoId: number,
    pipeline: Pipeline,
  ) => Promise<unknown>;
  /** Best-effort cleanup of orphaned/older active runs for the same Merge Train ID. */
  readonly cancelSupersededTrain?: (
    repoId: number,
    pipeline: Pipeline,
  ) => Promise<unknown>;
  /** Gates pre-publication push main supersession (`AI-823`). */
  readonly supersedeMainEnabled?: () => Promise<boolean>;
  /** Returns a newer default-branch tip SHA when a push main commit is already superseded. */
  readonly mainSupersededBy?: (
    pipeline: Pipeline,
    defaultBranch: string,
  ) => Promise<string | null>;
  /** Best-effort pre-publication push main coalescing (`AI-823`). */
  readonly cancelSupersededMain?: (
    repoId: number,
    pipeline: Pipeline,
    defaultBranch: string,
  ) => Promise<unknown>;
};

function isNonWorkPrLifecycleEvent(pipeline: Pipeline): boolean {
  return (
    pipeline.event === "pull_request_closed" ||
    (pipeline.event === "pull_request_metadata" &&
      !isPrVerificationEvent(pipeline))
  );
}

async function authenticatedRequest(context: Context, options: AppOptions) {
  const body = await context.req.text();
  const headers: Record<string, string> = {};
  for (const [name, value] of Object.entries(context.req.header())) {
    headers[name.toLowerCase()] = value;
  }
  const verified = await verifySignedRequest(
    { method: context.req.method, url: context.req.url, headers, body },
    await options.publicKey(),
  );
  if (!verified) return context.json({ error: "invalid signature" }, 401);
  const parsed = ConfigExtensionRequestSchema.safeParse(
    parseSignedPayload(body),
  );
  if (!parsed.success) return context.json({ error: "malformed request" }, 400);
  const { repo, pipeline } = parsed.data;
  const authorization = authorizePipeline(pipeline);
  if (!authorization.allowed) {
    // Non-work PR lifecycle webhooks (merge-bot closing/retargeting PRs,
    // review bots editing descriptions/labels) never run CI for any actor.
    // Returning empty configs avoids recording spurious 403 error pipelines
    // against a trusted PR's head SHA.
    if (
      !pipeline.from_fork &&
      isNonWorkPrLifecycleEvent(pipeline) &&
      TRUSTED_ACTORS.includes(pipeline.author)
    ) {
      return context.json({ configs: [] });
    }
    console.warn(`refused pipeline for ${repo.name}: ${authorization.reason}`);
    return context.json({ error: "actor is not permitted to run CI" }, 403);
  }
  return { repo, pipeline, authorization };
}

async function extendedVerifyResponse(
  context: Context,
  options: AppOptions,
  {
    repo,
    pipeline,
    owner,
    enabled,
  }: {
    repo: { id: number; default_branch: string };
    pipeline: Pipeline;
    owner: boolean;
    enabled: () => Promise<boolean>;
  },
) {
  if (!isExtendedRequest(pipeline)) return;
  if (!owner || !(await enabled()))
    return context.json(
      { error: "extended verification lane is not enabled for this request" },
      403,
    );
  let request: ExtendedRequest | undefined;
  try {
    request = extendedRequest(pipeline, repo.default_branch, owner);
  } catch {
    return context.json(
      { error: "invalid extended verification request" },
      400,
    );
  }
  if (request === undefined) return;
  const source = request.source;
  const { target, emit } = await sourcePinnedEmitter(
    pipeline,
    source === pipeline.commit
      ? pipeline
      : extendedSourcePipeline(
          pipeline,
          await options.changedBase(repo.id, repo.default_branch),
        ),
    (selected) =>
      pipelineEmitter(options, selected, repo.default_branch, {
        credentialless: false,
        trustDomain: "trusted",
      }),
  );
  const images = await resolveCiImages(target.commit, options.imageFetcher);
  return context.json({
    configs: emit(
      target.commit === source
        ? extendedSteps(images, request)
        : [extendedSupersededStep(images.base)],
    ),
  });
}

async function shouldSkipMergeTrainFirstPr(
  pipeline: Pipeline,
  access: {
    readonly credentialless: boolean;
    readonly mergeTrain?: MergeTrainSelection | undefined;
  },
  mergeTrainFirstEnabled: () => Promise<boolean>,
): Promise<boolean> {
  return (
    isPrVerificationEvent(pipeline) &&
    !isDraftPrEvent(pipeline) &&
    !access.credentialless &&
    access.mergeTrain === undefined &&
    pipeline.variables["CI_FULL_PR_VERIFY"] !== "1" &&
    (await mergeTrainFirstEnabled())
  );
}

async function shouldSkipSupersededMain(
  pipeline: Pipeline,
  defaultBranch: string,
  options: Pick<AppOptions, "supersedeMainEnabled" | "mainSupersededBy">,
): Promise<boolean> {
  if (
    pipeline.event !== "push" ||
    pipeline.branch !== defaultBranch ||
    options.mainSupersededBy === undefined
  ) {
    return false;
  }
  try {
    if ((await options.supersedeMainEnabled?.()) !== true) return false;
    const tip = await options.mainSupersededBy(pipeline, defaultBranch);
    if (tip === null) return false;
    process.stdout.write(
      `${JSON.stringify({
        component: "superseded-main",
        currentPipeline: pipeline.number,
        skippedAsSupersededBy: tip,
      })}\n`,
    );
    return true;
  } catch {
    return false;
  }
}

async function handleCiConfig(
  context: Context,
  options: AppOptions,
  gates: {
    maintenanceEnabled: (manual: boolean) => Promise<boolean>;
    extendedVerifyEnabled: () => Promise<boolean>;
    mergeTrainFirstEnabled: () => Promise<boolean>;
    publishDelivery: (branch: string) => Promise<boolean>;
  },
) {
  const request = await authenticatedRequest(context, options);
  if (request instanceof Response) return request;
  const { repo, pipeline, authorization } = request;
  const benchmark = await benchmarkResponse(context, options, pipeline, {
    defaultBranch: repo.default_branch,
    authorization,
  });
  if (benchmark !== undefined) return benchmark;
  const extended = await extendedVerifyResponse(context, options, {
    repo,
    pipeline,
    owner: authorization.actorClass === "owner-controlled",
    enabled: gates.extendedVerifyEnabled,
  });
  if (extended !== undefined) return extended;
  const maintenance = await maintenanceMode(
    pipeline,
    repo.default_branch,
    authorization.actorClass === "owner-controlled",
    gates.maintenanceEnabled,
  );
  if ("error" in maintenance)
    return context.json({ error: maintenance.error }, maintenance.status);
  if (
    Object.keys(pipeline.variables).some((k) => k.startsWith("TOFU_PLATFORM_"))
  )
    return context.json(
      {
        error: "Infrastructure plan and apply operations run through Delivery",
      },
      400,
    );

  const access = await resolveAccessOrReject(context, options, {
    repo,
    pipeline,
    authorization,
  });
  if (access instanceof Response) return access;
  const verification =
    isPrVerificationEvent(pipeline) || access.mergeTrain !== undefined;
  const selectionContext = {
    event: verification ? "pull_request" : pipeline.event,
    branch: pipeline.branch,
    defaultBranch: repo.default_branch,
    changedFiles: pipeline.changed_files,
  };
  if (maintenance.kind !== undefined) {
    return maintenancePipelineResponse(context, options, {
      repo,
      pipeline,
      kind: maintenance.kind,
      access,
    });
  }
  if (!isWorkEvent(selectionContext)) return context.json({ configs: [] });
  if (
    await shouldSkipMergeTrainFirstPr(
      pipeline,
      access,
      gates.mergeTrainFirstEnabled,
    )
  ) {
    await cleanupSupersededPr(options.cancelSupersededPr, repo.id, pipeline);
    return context.json({ configs: [] });
  }
  if (await shouldSkipSupersededMain(pipeline, repo.default_branch, options)) {
    return context.json({ configs: [] });
  }

  const images = await resolveCiImages(pipeline.commit, options.imageFetcher);
  const emit = await pipelineEmitter(
    options,
    pipeline,
    repo.default_branch,
    access,
  );
  const limited = limitedPrSteps({
    images,
    pipeline,
    context: selectionContext,
    credentialless: access.credentialless,
    mergeTrainBase: access.mergeTrain?.baseSha,
  });
  if (limited !== undefined) {
    const configs = emit(limited);
    await cleanupSupersededPr(
      options.cancelSupersededPr,
      repo.id,
      pipeline,
      access.credentialless,
    );
    await cleanupSupersededTrain(
      options.cancelSupersededTrain,
      repo.id,
      pipeline,
    );
    return context.json({ configs });
  }
  const selected = await resolveSelectedPipelineSteps(options, {
    repo,
    pipeline,
    images,
    emit,
    access,
    selectionContext,
    verification,
    separateMaintenanceEnabled: maintenance.enabled,
    publishDelivery: gates.publishDelivery,
  });
  const configs = emit(
    withPrCompletion(selected, options, pipeline, {
      images,
      stack: access.stack,
      mergeTrain: access.mergeTrain,
    }),
  );
  await cleanupSupersededPr(options.cancelSupersededPr, repo.id, pipeline);
  await cleanupSupersededTrain(
    options.cancelSupersededTrain,
    repo.id,
    pipeline,
  );
  await cleanupSupersededMain({
    repoId: repo.id,
    pipeline,
    defaultBranch: repo.default_branch,
    enabled: options.supersedeMainEnabled,
    cancel: options.cancelSupersededMain,
  });
  return context.json({ configs });
}

export function createApp(options: AppOptions): Hono {
  const app = new Hono();
  registerErrorBoundary(app, options.reportError);
  const gates = {
    maintenanceEnabled:
      options.maintenanceEnabled ?? (() => Promise.resolve(false)),
    extendedVerifyEnabled:
      options.extendedVerifyEnabled ?? (() => Promise.resolve(false)),
    mergeTrainFirstEnabled:
      options.mergeTrainFirstEnabled ?? (() => Promise.resolve(false)),
    publishDelivery:
      options.deliveryPublicationEnabled ?? (() => Promise.resolve(false)),
  };
  app.get("/healthz", (context) => context.text("ok"));
  app.post("/ciconfig", (context) => handleCiConfig(context, options, gates));
  return app;
}
