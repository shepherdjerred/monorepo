import { tofuStackPolicy } from "@shepherdjerred/ops-model/platform-policy.ts";
import { DeliveryError } from "#domain/error.ts";
import { requireScope } from "#infrastructure/auth.ts";
import type { DeliveryContext } from "#infrastructure/delivery-context.ts";
import { audit, fingerprint } from "#infrastructure/delivery-records.ts";
import type { Principal } from "#shared/contract.ts";
import {
  PlatformRecoveryNativeReceiptSchema,
  RecordPlatformRecoveryPlanSchema,
  ApprovePlatformRecoveryPlanSchema,
  type PlatformRecoveryNativeReceipt,
  type RecordPlatformRecoveryPlan,
  type ApprovePlatformRecoveryPlan,
} from "#shared/platform-recovery-contract.ts";
import {
  findIntent,
  intentDetail,
  updateIntentDetail,
} from "#infrastructure/recovery-intents.ts";
import { pendingRecovery } from "./ownership.ts";
import { platformIntentView, recoveryTofuSource } from "./context.ts";
import {
  canceledPlatformPlan,
  requireRecoveryPlanCanApply,
} from "./canceled-plan.ts";
import { verifyFailedApprovalPlanReceipt } from "./failed-approval-plan.ts";

export async function recordPlatformRecoveryNative(
  this: DeliveryContext,
  ...args: [string, PlatformRecoveryNativeReceipt, Principal]
) {
  const [id, raw, actor] = args;
  requireScope(actor, "execute");
  const input = PlatformRecoveryNativeReceiptSchema.parse(raw);
  return this.database.$transaction(async (tx) => {
    const { intent, row, stored } = await pendingRecovery(tx, id);
    if (intent.executionSource !== undefined && input.action !== "plan")
      throw new DeliveryError(
        "FORBIDDEN",
        "Failed approval recovery can checkpoint only its proof plan",
      );
    if (input.action === "apply" && row.status === "canceled")
      await requireRecoveryPlanCanApply(tx, row.id, stored);
    if (input.receipt.requestId !== id)
      throw new DeliveryError(
        "INVALID",
        "Recovery native Job must bind its exact intent identity",
      );
    const receipts = intent.nativeReceipts;
    if (receipts.some((entry) => fingerprint(entry) === fingerprint(input)))
      return intent;
    if (
      receipts.length >= 20 ||
      receipts.some(
        (entry) =>
          entry.receipt.name === input.receipt.name ||
          (input.action !== "inspect" && entry.action === input.action),
      )
    )
      throw new DeliveryError(
        "CONFLICT",
        "Recovery native action identity is immutable and bounded",
      );
    const updated = await updateIntentDetail(tx, id, {
      nativeReceipts: [...receipts, input],
    });
    await audit(tx, actor, {
      action: "platform.recovery_native",
      entityId: id,
      requestId: input.receipt.uid,
      metadata: input,
    });
    return platformIntentView(updated);
  });
}

export async function recordPlatformRecoveryPlan(
  this: DeliveryContext,
  ...args: [string, RecordPlatformRecoveryPlan, Principal]
) {
  const [id, raw, actor] = args;
  requireScope(actor, "execute");
  const input = RecordPlatformRecoveryPlanSchema.parse(raw);
  return this.database.$transaction(async (tx) => {
    const { intent, row } = await pendingRecovery(tx, id);
    await verifyFailedApprovalPlanReceipt(tx, intent, input);
    const digest = fingerprint(input);
    if (intent.planFingerprint !== null) {
      if (intent.planFingerprint !== digest)
        throw new DeliveryError(
          "CONFLICT",
          "Recovery saved plan bytes and identity are immutable",
        );
      return input.receipt;
    }
    const source = await recoveryTofuSource(tx, row),
      receipt = input.receipt;
    const entries = intent.nativeReceipts;
    if (source === null)
      throw new DeliveryError(
        "INVALID",
        "Only OpenTofu recovery has a saved plan",
      );
    if (
      receipt.recoveryIntentId !== id ||
      receipt.sourceBuildId !== source.sourceBuildId ||
      receipt.sourceRevision !== source.sourceRevision ||
      receipt.stack !== source.stack ||
      !entries.some(
        (entry) =>
          entry.action === "plan" &&
          fingerprint(entry.receipt) === fingerprint(receipt.nativeJob),
      )
    )
      throw new DeliveryError(
        "INVALID",
        "Recovery plan differs from its original source, stack or checkpointed native Job",
      );
    if (
      Date.parse(receipt.createdAt) > Date.now() + 5000 ||
      Date.parse(receipt.expiresAt) <= Date.now()
    )
      throw new DeliveryError(
        "CONFLICT",
        "Recovery plan is outside its execution window",
      );
    const canceledPlan =
      row.status === "canceled"
        ? await canceledPlatformPlan(tx, row.id)
        : undefined;
    await updateIntentDetail(tx, id, {
      planReceipt: receipt,
      encryptedPlan: input.encryptedPlan,
      planFingerprint: digest,
      ...(input.approvalWaitFailure === undefined
        ? {}
        : { approvalWaitFailure: input.approvalWaitFailure }),
      ...(canceledPlan === undefined ? {} : { canceledPlanProof: true }),
    });
    await audit(tx, actor, {
      action: "platform.recovery_plan",
      entityId: id,
      requestId: receipt.nativeJob.uid,
      metadata: { planDigest: receipt.planDigest, planFingerprint: digest },
    });
    return receipt;
  });
}
export async function platformRecoveryPlan(
  this: DeliveryContext,
  id: string,
  actor: Principal,
) {
  requireScope(actor, "execute");
  const detail = intentDetail(await findIntent(this.database, id, "platform"));
  return RecordPlatformRecoveryPlanSchema.parse({
    receipt: detail["planReceipt"],
    encryptedPlan: detail["encryptedPlan"],
    approvalWaitFailure: detail["approvalWaitFailure"],
  });
}
export async function approvePlatformRecoveryPlan(
  this: DeliveryContext,
  ...args: [string, ApprovePlatformRecoveryPlan, Principal]
) {
  const [id, raw, actor] = args;
  requireScope(actor, "approve");
  const input = ApprovePlatformRecoveryPlanSchema.parse(raw);
  return this.database.$transaction(async (tx) => {
    const { intent, row, stored } = await pendingRecovery(tx, id),
      source = await recoveryTofuSource(tx, row);
    if (intent.executionSource !== undefined)
      throw new DeliveryError(
        "FORBIDDEN",
        "Failed approval recovery proof cannot be approved for apply",
      );
    if (row.status === "canceled")
      await requireRecoveryPlanCanApply(tx, row.id, stored);
    if (
      source === null ||
      tofuStackPolicy(source.stack).mode !== "reviewed-plan"
    )
      throw new DeliveryError(
        "INVALID",
        "Only existing reviewed-plan stack policy requires recovery approval",
      );
    if (
      intent.planFingerprint !== input.planFingerprint ||
      intent.planReceipt === null
    )
      throw new DeliveryError(
        "CONFLICT",
        "Approval must name the exact immutable recovery plan",
      );
    const current = intent.planApproval;
    if (current !== null) {
      if (
        current.actorId !== actor.id ||
        current.planFingerprint !== input.planFingerprint ||
        current.decision !== input.decision ||
        current.reason !== input.reason
      )
        throw new DeliveryError(
          "CONFLICT",
          "Recovery plan approval is immutable",
        );
      return intent;
    }
    const approval = {
      ...input,
      actorId: actor.id,
      createdAt: new Date().toISOString(),
    };
    const updated = await updateIntentDetail(tx, id, {
      planApproval: approval,
    });
    await audit(tx, actor, {
      action: "platform.recovery_plan_approval",
      entityId: id,
      requestId: id,
      metadata: approval,
    });
    return platformIntentView(updated);
  });
}
