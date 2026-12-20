import { DeliveryError } from "#domain/error.ts";
import type { DeploymentDetail, Principal } from "#shared/contract.ts";
import {
  RecoveryIntentRequestSchema,
  type RecoveryIntentRequest,
} from "#shared/model/route-contract.ts";
import type { RecoveryIntentKind } from "#shared/recovery-intent.ts";
import { forumReleaseOf, siteReleaseOf } from "#shared/model/recipe-view.ts";
import { requireScope } from "#infrastructure/auth.ts";
import type { DeliveryContext } from "#infrastructure/delivery-context.ts";
import { detail as readDetail } from "#infrastructure/delivery-read.ts";
import { requestPlatformRecovery } from "#infrastructure/platform-recovery/requests.ts";
import { requestWorkerRecovery } from "#infrastructure/worker-pool/recovery.ts";
import { requestContentRecovery } from "#infrastructure/content-recovery/requests.ts";
import {
  fingerprint,
  lock,
  required,
} from "#infrastructure/delivery-records.ts";
import { createIntent } from "#infrastructure/recovery-intents.ts";
import { modelTofuTarget } from "#infrastructure/platform-recovery/context.ts";
import { recoveryIntentView } from "#infrastructure/selection/views.ts";
import type { createRecoveryInspector } from "#infrastructure/recovery.ts";

type RecoveryInspector = ReturnType<typeof createRecoveryInspector>;

/** Which independent reader settles a quarantined deployment (4.15). */
export function recoveryKindOf(
  detail: DeploymentDetail,
): Exclude<RecoveryIntentKind, "forum-baseline"> {
  const deployment = detail.deployment;
  if (
    deployment.platformSnapshot !== null ||
    deployment.controlPlaneSnapshot !== null
  )
    return "platform";
  if (deployment.workerSnapshot !== null) return "worker";
  // A model tofu recipe has no Application: its saved plan, native Jobs and
  // state marker are inspected by platform recovery.
  if (modelTofuTarget(detail) !== null) return "platform";
  const definition = detail.pipeline.definition;
  // A static-site recipe has no Application at all; it recovers through a
  // content intent, as contentRecoveryKind resolves it.
  return definition.kind === "static-site" ||
    siteReleaseOf(definition) !== undefined ||
    forumReleaseOf(definition) !== undefined
    ? "content"
    : "argo";
}

/**
 * A Forum release that failed before its Argo operation started — either
 * before recording its sync stage (with an apply-safety stage recorded) or
 * with its sync stage still running — may be asked to settle by Application
 * readback instead of native Forum repair (AI-884): its release Job runs
 * only inside the Argo operation, so the reader's unsynced / never-requested
 * proof, which fails closed on any other state, is the whole question. Every
 * other deployment keeps its own kind.
 */
function requestedKind(
  detail: DeploymentDetail,
  expectedKind: RecoveryIntentRequest["expectedKind"],
) {
  const kind = recoveryKindOf(detail);
  const hasSync = detail.stages.some((stage) =>
    stage.key.endsWith("step-sync"),
  );
  const forumPreOperation =
    kind === "content" &&
    expectedKind === "argo" &&
    forumReleaseOf(detail.pipeline.definition) !== undefined &&
    (detail.stages.some(
      (stage) => stage.key.endsWith("step-sync") && stage.status === "running",
    ) ||
      (!hasSync &&
        detail.stages.some((stage) =>
          stage.key.endsWith("step-apply-safety"),
        )));
  return forumPreOperation ? "argo" : kind;
}

/**
 * An ordinary Application deployment's intent: settled later by the
 * independent Application readback (`POST /recovery-intents/:id/settle`).
 */
async function argoIntent(
  this: DeliveryContext,
  detail: DeploymentDetail,
  input: RecoveryIntentRequest,
  actor: Principal,
) {
  return this.database.$transaction(async (tx) => {
    await lock(tx, `deployment:${detail.deployment.id}`);
    const id = `argo/${input.requestId}`;
    const existing = await tx.recoveryIntent.findUnique({ where: { id } });
    if (existing !== null) return existing.id;
    const row = required(
      await tx.deployment.findUnique({ where: { id: detail.deployment.id } }),
      "Deployment",
    );
    const env = await tx.environment.findUniqueOrThrow({
      where: { id: row.environmentId },
    });
    if (!row.recoveryRequired)
      throw new DeliveryError(
        "CONFLICT",
        "Deployment does not require recovery",
      );
    if (env.generation !== input.expectedGeneration)
      throw new DeliveryError(
        "CONFLICT",
        "Environment binding generation changed since the request was prepared",
      );
    const intent = await createIntent(tx, {
      id,
      kind: "argo",
      deploymentId: row.id,
      requestedBy: actor.id,
      reason: input.reason,
      expectedGeneration: env.generation,
      snapshotFingerprint: fingerprint({
        deploymentId: row.id,
        resultFingerprint: row.resultFingerprint,
        generation: env.generation,
      }),
      ...(input.step === undefined ? {} : { step: input.step }),
    });
    return intent.id;
  });
}

/** The per-kind request a specialized reader settles; each returns the intent's id. */
async function specializedIntent(
  this: DeliveryContext,
  target: {
    kind: "platform" | "worker" | "minecraft" | "content";
    deploymentId: string;
  },
  input: {
    requestId: string;
    expectedEnvironmentGeneration: number;
    reason: string;
    failedApprovalProof?: true;
  },
  actor: Principal,
): Promise<string> {
  const { kind, deploymentId } = target;
  if (kind === "minecraft") {
    throw new DeliveryError(
      "INVALID",
      "Minecraft recovery was removed. Releases restart the retained volume. Scheduled Velero backups are the only backup.",
    );
  }
  const requests = {
    platform: async () =>
      requestPlatformRecovery.call(this, deploymentId, input, actor),
    worker: async () =>
      requestWorkerRecovery.call(this, deploymentId, input, actor),
    content: async () =>
      requestContentRecovery.call(this, deploymentId, input, actor),
  };
  const intent = await requests[kind]();
  return intent.id;
}

/**
 * `POST /deployments/:id/recovery-intents` (admin, I1): one route over the
 * unified intent table; the deployment's kind picks the reader that will
 * settle it.
 */
export async function requestRecoveryIntent(
  this: DeliveryContext,
  ...args: [
    deploymentId: string,
    raw: RecoveryIntentRequest,
    actor: Principal,
    inspect?: RecoveryInspector,
  ]
) {
  const [deploymentId, raw, actor, inspect] = args;
  requireScope(actor, "admin");
  const input = RecoveryIntentRequestSchema.parse(raw);
  const detail = await readDetail.call(this, deploymentId);
  const kind = requestedKind(detail, input.expectedKind);
  // A Forum override opens an intent only once its readback already proves
  // the request never reached an operation: an inapplicable argo intent could
  // neither settle nor be abandoned, and would block native Forum recovery.
  if (kind === "argo" && recoveryKindOf(detail) !== "argo") {
    if (inspect === undefined)
      throw new DeliveryError(
        "PAUSED",
        "Forum Application readback requires the independent recovery reader; no intent was opened",
      );
    await inspect(detail, { reason: input.reason });
  }
  if (input.expectedKind !== undefined && input.expectedKind !== kind)
    throw new DeliveryError(
      "INVALID",
      `Deployment ${deploymentId} recovers through a ${kind} intent, not ${input.expectedKind}; no intent was opened`,
    );
  if (kind !== "argo" && input.step !== undefined)
    throw new DeliveryError(
      "INVALID",
      `A ${kind} recovery intent names no sub-step`,
    );
  if (
    input.failedApprovalProof === true &&
    (kind !== "platform" || input.expectedKind !== "platform")
  )
    throw new DeliveryError(
      "INVALID",
      "Failed approval proof requires explicit platform recovery",
    );
  const specialized = {
    requestId: input.requestId,
    expectedEnvironmentGeneration: input.expectedGeneration,
    reason: input.reason,
    ...(input.failedApprovalProof === true
      ? { failedApprovalProof: true as const }
      : {}),
  };
  const intentId =
    kind === "argo"
      ? await argoIntent.call(this, detail, input, actor)
      : await specializedIntent.call(
          this,
          { kind, deploymentId },
          specialized,
          actor,
        );
  return recoveryIntentView(
    await this.database.recoveryIntent.findUniqueOrThrow({
      where: { id: intentId },
    }),
  );
}

/** `GET /recovery-intents/:id`. */
export async function recoveryIntent(this: DeliveryContext, intentId: string) {
  return recoveryIntentView(
    required(
      await this.database.recoveryIntent.findUnique({
        where: { id: intentId },
      }),
      "Recovery intent",
    ),
  );
}
