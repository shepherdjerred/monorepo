import { writeFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import type { Database } from "#infrastructure/database.ts";
import type { nativeStorageFixture } from "#automation/native-recovery/test-fixture.ts";
import { PrismaNativeRecovery } from "#infrastructure/native-recovery/service.ts";
import { reconcileCompensationHousehold } from "./fixtures/household.ts";
import { prepareMediaRestore } from "#infrastructure/recovery.ts";
import { NativeStoredScopeSchema } from "#shared/native-recovery/lifecycle.ts";
import { nativeReviewPlexFixture } from "#automation/native-recovery/fixtures/plex.ts";
import { createNativeFileActivities } from "#automation/native-recovery/activities.ts";
import { grantTestExclusionProofs } from "#testing/exclusion.ts";

type Setup = Awaited<ReturnType<typeof nativeStorageFixture>>;

/** Real physical review and positive household release; no fixture epoch grant. */
export async function grantNativePredecessor(db: Database, setup: Setup) {
  const { prior, runtime, restore, asset } = setup;
  const service = new PrismaNativeRecovery(db);
  const prepared = await service.prepare(prior.actor, crypto.randomUUID(), {
    restoreOperationId: restore.id,
    recoveryEpoch: runtime.recoveryEpoch,
    runtimeVersion: runtime.version,
    activation: "activate",
    assetIds: [asset.id],
  });
  const input = {
    planId: z.uuid().parse(prepared.nativeRecoveryId),
    operationId: z.uuid().parse(prepared.operationId),
  };
  const plan = await db.nativeRecoveryPlan.findUniqueOrThrow({
    where: { id: input.planId },
  });
  const network = await nativeReviewPlexFixture(
    prior.context,
    NativeStoredScopeSchema.parse(plan.scope),
  );
  const files = createNativeFileActivities(setup.context);
  await network.observe(input);
  await files.prepareNativeRecoveryFiles(input);
  const detail = await service.detail(prior.actor, input.planId);
  const approved = await service.apply(
    prior.actor,
    crypto.randomUUID(),
    input.planId,
    {
      expectedVersion: detail.version,
      planHash: z.string().parse(detail.planHash),
      recoveryEpoch: runtime.recoveryEpoch,
      runtimeVersion: runtime.version,
      acknowledgePhysicalOwnershipOnly: true,
      acknowledgeRecoveryHolds: true,
      acknowledgeSubtitlePolicies: true,
    },
  );
  const approval = {
    planId: input.planId,
    operationId: z.uuid().parse(approved.operationId),
  };
  await network.observe(approval);
  await files.applyNativeRecoveryFiles(approval);
  await releaseHousehold(db, setup);
  return db.nativeRecoveryReceipt.findUniqueOrThrow({
    where: { planId: input.planId },
  });
}

async function releaseHousehold(db: Database, setup: Setup) {
  const { file, prior } = setup;
  await reconcileCompensationHousehold(db, {
    owner: prior.actor,
    requester: file.user,
    mediaIds: [file.media.id],
    kind: "movie",
    serverMachineId: "server",
  });
  file.context.serverMachineId = "server";
}

/** Fresh restore bookkeeping and exclusion proofs; old grants and file records are untouched. */
export async function restoreNativeFixtureAgain(
  db: Database,
  setup: Setup,
): Promise<Setup> {
  const priorRuntime = await db.mediaRuntimeState.findUniqueOrThrow({
    where: { id: "singleton" },
  });
  const recoveryId = crypto.randomUUID();
  await prepareMediaRestore(db, {
    recoveryId,
    expectedEpoch: priorRuntime.recoveryEpoch,
    reason: "Actual interrupted native-granted publication",
  });
  const proofs = await grantTestExclusionProofs(db, setup.prior.actor.id);
  for (const proof of proofs) {
    const roots =
      setup.file.context.roots[
        proof.libraryRoot === "/data/movies" ? "movies" : "tv"
      ];
    await writeFile(
      path.join(roots.library, ".plexignore"),
      proof.rootMarkerAfter,
    );
    await writeFile(
      path.join(roots.control, ".plexignore"),
      proof.controlMarkerAfter,
    );
  }
  return {
    ...setup,
    runtime: await db.mediaRuntimeState.findUniqueOrThrow({
      where: { id: "singleton" },
    }),
    restore: await db.operation.findUniqueOrThrow({
      where: { idempotencyKey: `restore-observe:${recoveryId}` },
    }),
  };
}
