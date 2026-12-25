import {
  RequestPlatformRecoverySchema,
  PlatformRecoveryContextSchema,
  type RequestPlatformRecovery,
  type Principal,
} from "#shared/contract.ts";
import { requireScope } from "#infrastructure/auth.ts";
import { DeliveryError } from "#domain/error.ts";
import type { DeliveryContext } from "#infrastructure/delivery-context.ts";
import { detail as readDetail } from "#infrastructure/delivery-read.ts";
import {
  audit,
  lock,
  remember,
  request,
  required,
} from "#infrastructure/delivery-records.ts";
import { createIntent, findIntent } from "#infrastructure/recovery-intents.ts";
import type { Transaction } from "#infrastructure/delivery-data.ts";
import { Prisma } from "#generated/prisma/client.ts";
import { canceledPlatformPlan } from "./canceled-plan.ts";
import {
  acceptedRecoveryExecutor,
  failedApprovalPlatformPlan,
  failedApprovalPlanBinding,
} from "./failed-approval-plan.ts";
import {
  heldPlatformRecovery,
  modelRecoveryRunsJob,
  platformIntentView,
  platformSettlements,
} from "./context.ts";

async function platformIntentSource(
  tx: Transaction,
  deploymentId: string,
  failedApprovalProof: true | undefined,
  repositoryId: number,
) {
  const candidate = await failedApprovalPlatformPlan(tx, deploymentId);
  if (candidate === undefined && failedApprovalProof === true)
    throw new DeliveryError(
      "CONFLICT",
      "No unapproved saved plan stopped at its approval step",
    );
  if (candidate === undefined) return;
  if (failedApprovalProof !== true)
    throw new DeliveryError(
      "CONFLICT",
      "Failed approval-wait proof requires the fixed-checkout operator",
    );
  return acceptedRecoveryExecutor(tx, repositoryId);
}

export async function requestPlatformRecovery(
  this: DeliveryContext,
  deploymentId: string,
  raw: RequestPlatformRecovery,
  actor: Principal,
) {
  requireScope(actor, "admin");
  const input = RequestPlatformRecoverySchema.parse(raw),
    requestInput = { deploymentId, ...input };
  return this.database.$transaction(async (tx) => {
    const previous = await request(tx, actor, {
      requestId: input.requestId,
      input: requestInput,
      resultType: "platform-recovery",
    });
    if (previous !== null)
      return platformIntentView(
        await findIntent(tx, previous.resultId, "platform"),
      );
    await lock(tx, "delivery:claim");
    await lock(tx, `deployment:${deploymentId}`);
    const initial = required(
      await tx.deployment.findUnique({ where: { id: deploymentId } }),
      "Platform recovery source",
    );
    await lock(tx, `environment:${initial.environmentId}`);
    const source = await heldPlatformRecovery(tx, {
      deploymentId,
      expectedEnvironmentGeneration: input.expectedEnvironmentGeneration,
    });
    const pending = await tx.recoveryIntent.findFirst({
      where: { deploymentId, status: "pending" },
    });
    if (pending !== null)
      throw new DeliveryError(
        "CONFLICT",
        "This quarantined infrastructure operation already has a pending independent inspection",
      );
    const executionSource = await platformIntentSource(
      tx,
      deploymentId,
      input.failedApprovalProof,
      this.repositoryId,
    );
    const jobExecutor =
      executionSource === undefined && modelRecoveryRunsJob(source)
        ? await acceptedRecoveryExecutor(tx, this.repositoryId)
        : undefined;
    const pins = {
      ...(executionSource === undefined ? {} : { executionSource }),
      ...(jobExecutor === undefined ? {} : { jobExecutor }),
    };
    const intent = await createIntent(tx, {
      id: input.requestId,
      kind: "platform",
      deploymentId,
      requestedBy: actor.id,
      reason: input.reason,
      expectedGeneration: input.expectedEnvironmentGeneration,
      snapshotFingerprint: source.snapshotFingerprint,
      workflowId: `delivery-platform-recovery/${input.requestId}`,
      detail: {
        nativeReceipts: [],
        ...pins,
      },
    });
    await tx.deployment.update({
      where: { id: deploymentId },
      data: { cancelRequested: true },
    });
    await remember(tx, actor, {
      requestId: input.requestId,
      input: requestInput,
      resultType: "platform-recovery",
      resultId: intent.id,
    });
    await audit(tx, actor, {
      action: "platform.recovery_requested",
      entityId: intent.id,
      requestId: input.requestId,
      metadata: {
        deploymentId,
        reason: input.reason,
        snapshotFingerprint: source.snapshotFingerprint,
        ...pins,
      },
    });
    return platformIntentView(intent);
  });
}

export async function platformRecovery(
  this: DeliveryContext,
  intentId: string,
  actor: Principal,
) {
  requireScope(actor, "read");
  const row = await findIntent(this.database, intentId, "platform");
  const detail = await readDetail.call(this, row.deploymentId);
  const priorId = detail.environment.acceptedDeploymentId;
  const prior = priorId === null ? null : await readDetail.call(this, priorId);
  const recoveryHistory = await this.database.recoveryIntent.findMany({
    where: { deploymentId: row.deploymentId, kind: "platform" },
    orderBy: { createdAt: "asc" },
  });
  const canceled =
    detail.deployment.status === "canceled"
      ? await canceledPlatformPlan(this.database, row.deploymentId)
      : undefined;
  const intent = platformIntentView(row);
  const failed =
    intent.executionSource === undefined
      ? undefined
      : await failedApprovalPlatformPlan(this.database, row.deploymentId);
  return PlatformRecoveryContextSchema.parse({
    intent,
    deployment: detail,
    priorDeployment: prior,
    recoveryHistory: recoveryHistory.map((entry) => platformIntentView(entry)),
    expectedSettlements: platformSettlements(
      detail,
      prior,
      await this.policy.selfHealEnabled(),
    ),
    ...(failed === undefined || intent.executionSource === undefined
      ? {}
      : {
          failedApprovalPlan: failedApprovalPlanBinding(
            failed,
            intent.executionSource,
          ),
        }),
    ...(canceled === undefined
      ? {}
      : {
          canceledPlan: {
            fingerprint: canceled.fingerprint,
            planDigest: canceled.receipt.planDigest,
            state: canceled.receipt.state,
          },
        }),
  });
}

export async function pendingPlatformRecovery(
  this: DeliveryContext,
  actor: Principal,
) {
  requireScope(actor, "execute");
  const rows = await this.database.recoveryIntent.findMany({
    where: {
      kind: "platform",
      status: "pending",
      detail: { path: ["executionSource"], equals: Prisma.AnyNull },
    },
    orderBy: { createdAt: "asc" },
    take: 100,
  });
  return { intents: rows.map((row) => platformIntentView(row)) };
}

export async function submittedPlatformRecovery(
  this: DeliveryContext,
  intentId: string,
  workflowId: string,
  actor: Principal,
) {
  requireScope(actor, "execute");
  const row = await findIntent(this.database, intentId, "platform");
  if (
    row.status !== "pending" ||
    row.workflowId !== workflowId ||
    platformIntentView(row).executionSource !== undefined
  )
    throw new DeliveryError(
      "CONFLICT",
      "Infrastructure recovery submission differs from the immutable pending Workflow",
    );
  return platformIntentView(
    await this.database.recoveryIntent.update({
      where: { id: intentId },
      data: { submittedAt: row.submittedAt ?? new Date() },
    }),
  );
}
