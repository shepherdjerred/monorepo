import { reportRejectedMachine } from "@shepherdjerred/bugsink-config/server";
import { Hono, type Context } from "hono";
import { ConfigExtensionRequestSchema, type Pipeline } from "#src/schemas.ts";
import { authorizePipeline, TRUSTED_ACTORS } from "#src/authorization.ts";
import type { AppOptions } from "#src/app-options.ts";
import { verifySignedRequest } from "#src/signature.ts";
import { isWorkEvent } from "#src/pipeline/select.ts";
import {
  resolveAccessOrReject,
  withPrCompletion,
} from "#src/pipeline/merge/proposal.ts";
import { resolveCiImages } from "#src/images.ts";
import type { MergeTrainSelection } from "#src/merge-train.ts";
import { isDraftPrEvent, isPrVerificationEvent } from "#src/pr-event.ts";
import { limitedPrSteps } from "#src/pipeline/draft.ts";
import { maintenanceMode } from "#src/pipeline/maintenance.ts";
import { benchmarkResponse } from "#src/pipeline/benchmark-response.ts";
import {
  extendedRequest,
  extendedSourcePipeline,
  extendedSteps,
  extendedSupersededStep,
  isExtendedRequest,
  type ExtendedRequest,
} from "#src/pipeline/extended.ts";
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
  if (!verified) {
    reportRejectedMachine({ operation: "webhook-signature" });
    return context.json({ error: "invalid signature" }, 401);
  }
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
    mergeTrainBrowserGateEnabled: () => Promise<boolean>;
    mergeTrainImageSmokeEnabled: () => Promise<boolean>;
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
    mergeTrainBrowserGateEnabled: gates.mergeTrainBrowserGateEnabled,
    mergeTrainImageSmokeEnabled: gates.mergeTrainImageSmokeEnabled,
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
    mergeTrainBrowserGateEnabled:
      options.mergeTrainBrowserGateEnabled ?? (() => Promise.resolve(false)),
    mergeTrainImageSmokeEnabled:
      options.mergeTrainImageSmokeEnabled ?? (() => Promise.resolve(false)),
    publishDelivery:
      options.deliveryPublicationEnabled ?? (() => Promise.resolve(false)),
  };
  app.get("/healthz", (context) => context.text("ok"));
  app.post("/ciconfig", (context) => handleCiConfig(context, options, gates));
  return app;
}
