import { z } from "zod";
import type { Prisma } from "#generated/prisma/client.ts";
import type { MediaActor } from "#application/auth.ts";
import { MediaError } from "#application/errors.ts";
import { snapshotHash } from "#migration/profile-import.ts";
import { queueOperation } from "#automation/store.ts";
import { runtimeAuthority } from "#infrastructure/handoff/authority.ts";
import { assertNativeOwner } from "./owner.ts";
import { assertNativeExclusion } from "./guards.ts";

type NativePrepareInput = {
  restoreOperationId: string;
  recoveryEpoch: number;
  runtimeVersion: number;
  activation: "activate" | "extend";
};

type NativeApplyInput = {
  expectedVersion: number;
  planHash: string;
  recoveryEpoch: number;
  runtimeVersion: number;
};

type JsonValue = Parameters<typeof snapshotHash>[0];

export async function prepareNativeRecoveryPlan<
  TInput extends NativePrepareInput,
  TScope,
>(
  tx: Prisma.TransactionClient,
  options: {
    actor: MediaActor;
    input: TInput;
    buildScope: (
      tx: Prisma.TransactionClient,
      input: TInput,
    ) => Promise<TScope>;
    lockScope: (
      tx: Prisma.TransactionClient,
      scope: NoInfer<TScope>,
    ) => Promise<unknown>;
    serializeScope?: (scope: NoInfer<TScope>) => JsonValue;
    operationKeyPrefix: string;
    operationKind: string;
    runtimeChangedMessage: string;
    scopeChangedMessage: string;
  },
) {
  const { actor, input } = options;
  const serialize =
    options.serializeScope ?? ((scope: TScope) => z.json().parse(scope));
  const initial = await options.buildScope(tx, input);
  await options.lockScope(tx, initial);
  await assertNativeOwner(tx, actor.id);
  await assertNativeExclusion(tx);
  const runtime = await tx.mediaRuntimeState.findUniqueOrThrow({
    where: { id: "singleton" },
  });
  const authority = await runtimeAuthority(tx);
  if (
    runtime.recoveryEpoch !== input.recoveryEpoch ||
    runtime.version !== input.runtimeVersion ||
    (input.activation === "activate"
      ? runtime.mode !== "observe" || runtime.ownershipConfirmed
      : !authority.active)
  )
    throw new MediaError(
      "native_runtime_changed",
      options.runtimeChangedMessage,
      409,
    );
  const scope = await options.buildScope(tx, input);
  if (snapshotHash(serialize(scope)) !== snapshotHash(serialize(initial)))
    throw new MediaError(
      "native_scope_changed",
      options.scopeChangedMessage,
      409,
    );
  const plan = await tx.nativeRecoveryPlan.create({
    data: {
      actorId: actor.id,
      restoreOperationId: input.restoreOperationId,
      recoveryEpoch: input.recoveryEpoch,
      runtimeVersion: input.runtimeVersion,
      requestHash: snapshotHash(input),
      scope: z.record(z.string(), z.json()).parse(scope),
    },
  });
  const operationId = await queueOperation(tx, {
    key: `${options.operationKeyPrefix}:${plan.id}`,
    kind: options.operationKind,
    targetId: plan.id,
    userId: actor.id,
    payload: { planId: plan.id },
  });
  return {
    nativeRecoveryId: plan.id,
    operationId,
    status: "queued",
    version: plan.version,
  };
}

export async function applyNativeRecoveryPlan<TScope>(
  tx: Prisma.TransactionClient,
  options: {
    actor: MediaActor;
    id: string;
    input: NativeApplyInput;
    scopeSchema: z.ZodType<TScope>;
    lockScope: (
      tx: Prisma.TransactionClient,
      scope: NoInfer<TScope>,
    ) => Promise<unknown>;
    assertSnapshot: (
      tx: Prisma.TransactionClient,
      id: string,
      scope: NoInfer<TScope>,
    ) => Promise<{
      plan: {
        state: string;
        version: number;
        planHash: string | null;
        recoveryEpoch: number;
        runtimeVersion: number;
        expiresAt: Date | null;
      };
    }>;
    operationKeyPrefix: string;
    operationKind: string;
    reviewChangedMessage: string;
  },
) {
  const { actor, id, input } = options;
  const initial = await tx.nativeRecoveryPlan.findUniqueOrThrow({
    where: { id },
  });
  const scope = options.scopeSchema.parse(initial.scope);
  await options.lockScope(tx, scope);
  await tx.$queryRaw`SELECT id FROM "NativeRecoveryPlan" WHERE id = ${id} FOR UPDATE`;
  await assertNativeOwner(tx, actor.id);
  const { plan } = await options.assertSnapshot(tx, id, scope);
  if (
    plan.state !== "awaiting_review" ||
    plan.version !== input.expectedVersion ||
    plan.planHash !== input.planHash ||
    plan.recoveryEpoch !== input.recoveryEpoch ||
    plan.runtimeVersion !== input.runtimeVersion ||
    plan.expiresAt === null ||
    plan.expiresAt <= new Date()
  )
    throw new MediaError(
      "native_review_changed",
      options.reviewChangedMessage,
      409,
    );
  await tx.nativeRecoveryPlan.update({
    where: { id },
    data: { state: "applying", version: { increment: 1 } },
  });
  const operationId = await queueOperation(tx, {
    key: `${options.operationKeyPrefix}:${id}:${input.planHash}`,
    kind: options.operationKind,
    targetId: id,
    userId: actor.id,
    payload: { planId: id, planHash: input.planHash, actorId: actor.id },
  });
  return {
    nativeRecoveryId: id,
    operationId,
    status: "queued",
    version: plan.version + 1,
  };
}
