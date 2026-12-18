import { Prisma } from "#generated/prisma/client.ts";
import { DeliveryError } from "#domain/error.ts";
import { requireScope } from "#infrastructure/auth.ts";
import type { DeliveryContext } from "#infrastructure/delivery-context.ts";
import { audit, fingerprint } from "#infrastructure/delivery-records.ts";
import { holdPlatformLock } from "#infrastructure/platform/lifecycle.ts";
import { AWAITING_HUMAN_GATE } from "#infrastructure/selection/views.ts";
import { deliveryOperationId } from "#shared/operation-id.ts";
import {
  ContentRecoveryIntentSchema,
  ContentRecoveryNativeReceiptSchema,
  DispatchBarrierSchema,
  type ContentRecoveryNativeReceipt,
  type DispatchBarrier,
  type Principal,
} from "#shared/contract.ts";
import { updateIntentDetail } from "#infrastructure/recovery-intents.ts";
import { pendingContentIntent } from "./ownership.ts";
import { contentIntentView } from "./context.ts";
import { createHash } from "node:crypto";
import { nativeReceipt } from "#infrastructure/platform/policy.ts";

export async function recordContentRecoveryNative(
  this: DeliveryContext,
  id: string,
  raw: ContentRecoveryNativeReceipt,
  actor: Principal,
) {
  requireScope(actor, "execute");
  const input = ContentRecoveryNativeReceiptSchema.parse(raw);
  return this.database.$transaction(async (tx) => {
    const { intent, row, env, targetKind } = await pendingContentIntent(tx, id);
    const original = input.action === "original";
    if (input.receipt.namespace === "delivery-worker-jobs") {
      if (
        !original ||
        row.workerSnapshot === null ||
        !row.stages.some(
          (stage) =>
            fingerprint(nativeReceipt(stage.message)) ===
            fingerprint(input.receipt),
        )
      )
        throw new DeliveryError(
          "CONFLICT",
          "Original worker receipt must match an exact frozen worker-stage request and UID; content repair never creates worker Jobs",
        );
    } else {
      if (
        targetKind !== "forum" ||
        input.receipt.namespace !== env.application ||
        (original
          ? input.receipt.name !==
              `storm-forum-release-${createHash("sha256").update(row.id).digest("hex").slice(0, 32)}` ||
            input.receipt.requestId !== row.id
          : input.receipt.requestId !==
            deliveryOperationId(`${id}:${input.action}`))
      )
        throw new DeliveryError(
          "CONFLICT",
          "Native Forum receipt differs from the exact original release or fixed recovery action",
        );
    }
    const previous = intent.nativeReceipts.find(
      (entry) =>
        entry.receipt.namespace === input.receipt.namespace &&
        entry.receipt.name === input.receipt.name,
    );
    if (previous !== undefined && fingerprint(previous) !== fingerprint(input))
      throw new DeliveryError(
        "CONFLICT",
        "Native content producer UID and specification are immutable",
      );
    const receipts =
      previous === undefined
        ? [...intent.nativeReceipts, input]
        : intent.nativeReceipts;
    ContentRecoveryIntentSchema.shape.nativeReceipts.parse(receipts);
    const updated = await updateIntentDetail(tx, id, {
      nativeReceipts: receipts,
    });
    await audit(tx, actor, {
      action: "content.recovery_native",
      entityId: id,
      requestId: input.receipt.requestId,
      metadata: input,
    });
    return contentIntentView(updated);
  });
}

export async function recordContentRecoveryBarrier(
  this: DeliveryContext,
  id: string,
  raw: DispatchBarrier,
  actor: Principal,
) {
  requireScope(actor, "execute");
  const input = DispatchBarrierSchema.parse(raw);
  return this.database.$transaction(async (tx) => {
    const { intent, row } = await pendingContentIntent(tx, id);
    if (
      intent.dispatchBarrier !== null &&
      fingerprint(intent.dispatchBarrier) !== fingerprint(input)
    )
      throw new DeliveryError(
        "CONFLICT",
        "Content producer barrier journal is immutable",
      );
    const other = await tx.recoveryIntent.count({
      where: {
        id: { not: id },
        barrier: { not: Prisma.DbNull },
        barrierRestoredAt: null,
      },
    });
    // Human-gated running deployments have no active in-cluster step (AI-572, AI-1339).
    const running = await tx.deployment.count({
      where: {
        id: { not: row.id },
        status: "running",
        NOT: AWAITING_HUMAN_GATE,
      },
    });
    // Only observations with live producer effects fence the barrier: an
    // unrestored journaled barrier (counted above), a running release, or a
    // Forum baseline with native work in flight. A dormant pending intent on
    // an unrelated target has no producer effect; its claims already fence
    // on the journaled barrier once this one lands (AI-1318).
    const forumBaselines = await tx.forumBaselineIntent.count({
      where: { status: { in: ["pending", "running"] } },
    });
    if (other !== 0 || running !== 0 || forumBaselines !== 0)
      throw new DeliveryError(
        "BUSY",
        "Drain all other running releases and independent observations before stopping the shared content producer",
      );
    await holdPlatformLock(tx, row.id, false);
    const updated = await tx.recoveryIntent.update({
      where: { id },
      data: { barrier: input },
    });
    await audit(tx, actor, {
      action: "content.recovery_barrier",
      entityId: id,
      requestId: id,
      metadata: { journal: input },
    });
    return contentIntentView(updated);
  });
}
