import { afterAll, expect } from "vitest";
import path from "node:path";
import { rm, writeFile } from "node:fs/promises";
import { z } from "zod";
import type { Database } from "#infrastructure/database.ts";
import type { MediaAutomationContext } from "#automation/context.ts";
import { automationTestHarness } from "#testing/automation.ts";
import { prepareMediaRestore } from "#infrastructure/recovery.ts";
import { grantTestExclusionProofs } from "#testing/exclusion.ts";
import {
  stageAndPromoteFixtureAttempt,
  type fileFixture,
} from "#automation/files/test-support.ts";
import { createPublicationActivities } from "#automation/publication.ts";
import { retentionPlexContext } from "#automation/retention/fixtures/plex.ts";
import {
  bindingTestExecution,
  preparePhysicalPublication,
} from "#automation/plex-binding/test-fixture.ts";
import { elapsedPublicationClient } from "#automation/files/plex-binding/elapsed-publication.test-support.ts";
import { observeMediaUpgradeCleanup } from "#automation/plex-binding/cleanup.ts";
import { nativeFileFixture } from "./test-fixture.ts";

type Fixture = Awaited<ReturnType<typeof fileFixture>>;
type Published = Awaited<ReturnType<Fixture["published"]>>;

export function settleTerminalPublication(
  db: Database,
  kind: "purged" | "cancelled",
  options: {
    context: MediaAutomationContext;
    afterRollback?: (file: Fixture, original: Published) => Promise<void>;
  },
) {
  return async (file: Fixture, original: Published): Promise<Published> => {
    const originalTransport = await retentionPlexContext(
      db,
      options.context,
      original.attempt.mediaIds,
    );
    const originalPublisher = createPublicationActivities(
      originalTransport.context,
    );
    expect(await originalPublisher.publishMediaToPlex(original.input)).toEqual({
      status: "available",
      reason: null,
    });
    await originalPublisher.finalizeMediaAcquisition(original.input);
    const inspect = file.context.inspect;
    if (inspect === undefined) throw new Error("Fixture inspector missing");
    file.context.inspect = async (name) => {
      const probe = await inspect(name);
      return {
        ...probe,
        streams: probe.streams.map((stream) =>
          stream.codec_type === "video"
            ? { ...stream, width: 3840, height: 1600 }
            : stream,
        ),
      };
    };
    const acquired = await file.acquisition(
      "Actual upgraded video contents for native recovery",
    );
    const { activities, attempt, entry } = await stageAndPromoteFixtureAttempt(
      file.context,
      db,
      acquired,
      { label: "Upgraded fixture" },
    );
    const transport = await retentionPlexContext(
      db,
      options.context,
      attempt.mediaIds,
    );
    const timing =
      kind === "purged"
        ? await elapsedPublicationClient(db, entry.assetId)
        : null;
    const publisher = createPublicationActivities({
      ...transport.context,
      db: timing?.db ?? db,
    });
    expect(await publisher.publishMediaToPlex(acquired.input)).toEqual({
      status: "available",
      reason: null,
    });
    await timing?.assertWritten();
    const cleanup = await db.upgradeCleanup.findUniqueOrThrow({
      where: {
        assetId_successorAssetId: {
          assetId: original.entry.assetId,
          successorAssetId: entry.assetId,
        },
      },
    });
    if (kind === "purged") {
      await createPublicationActivities(
        transport.context,
      ).finalizeMediaAcquisition(acquired.input);
      const operation = await db.operation.findUniqueOrThrow({
        where: { idempotencyKey: `upgrade-cleanup:${cleanup.id}` },
      });
      const input = { cleanupId: cleanup.id, operationId: operation.id };
      expect(
        await observeMediaUpgradeCleanup(
          transport.context,
          input,
          bindingTestExecution(),
        ),
      ).toEqual({ status: "observed" });
      expect(await activities.cleanupSupersededMediaFile(input)).toEqual({
        status: "purged",
      });
    } else {
      expect(await activities.rollbackMediaPromotion(acquired.input)).toEqual({
        status: "rolled_back",
      });
      const rollbackTransport = await retentionPlexContext(
        db,
        options.context,
        attempt.mediaIds,
      );
      expect(
        await createPublicationActivities(
          rollbackTransport.context,
        ).publishRolledBackMedia(acquired.input),
      ).toEqual({
        status: "available",
        reason: null,
      });
      file.context.inspect = inspect;
      await options.afterRollback?.(file, original);
    }
    return kind === "purged" ? { ...acquired, entry } : original;
  };
}

type NativeFixture = Awaited<ReturnType<typeof nativeFileFixture>>;
type SettleHook = NonNullable<
  NonNullable<Parameters<typeof nativeFileFixture>[3]>["settle"]
>;

export function removedNativeRecoveryHarness() {
  const harness = automationTestHarness();
  const directories: string[] = [];
  afterAll(async () => {
    for (const directory of directories)
      await rm(directory, { recursive: true, force: true });
  });
  return {
    harness,
    fixture: async (settle: SettleHook) => {
      const result = await nativeFileFixture(
        harness.database(),
        harness.context().cipher,
        "removed",
        {
          serverMachineId: "fixture-server",
          publication: preparePhysicalPublication,
          settle,
        },
      );
      directories.push(result.file.directory);
      return result;
    },
  };
}

export async function prepareSecondRestore(
  db: Database,
  f: NativeFixture,
  options: { reason: string; serverMachineId?: string },
) {
  const recoveryId = crypto.randomUUID();
  await prepareMediaRestore(db, {
    recoveryId,
    expectedEpoch: 1,
    reason: options.reason,
  });
  const proofs =
    options.serverMachineId === undefined
      ? await grantTestExclusionProofs(db, f.prior.actor.id)
      : await grantTestExclusionProofs(
          db,
          f.prior.actor.id,
          options.serverMachineId,
        );
  for (const proof of proofs) {
    const roots =
      f.context.files.roots[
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
  const restore = await db.operation.findUniqueOrThrow({
    where: { idempotencyKey: `restore-observe:${recoveryId}` },
  });
  const runtime = await db.mediaRuntimeState.findUniqueOrThrow({
    where: { id: "singleton" },
  });
  return { restore, runtime };
}

export async function applySecondNativeRecovery(
  f: NativeFixture,
  restoreId: string,
  runtimeVersion: number,
  onPrepared?: (
    detail: Awaited<ReturnType<NativeFixture["service"]["detail"]>>,
  ) => void,
) {
  const command = await f.service.prepare(f.prior.actor, crypto.randomUUID(), {
    restoreOperationId: restoreId,
    recoveryEpoch: 2,
    runtimeVersion,
    activation: "activate",
    assetIds: [f.asset.id],
  });
  const planId = z.uuid().parse(command.nativeRecoveryId);
  await f.observe({ planId, operationId: z.uuid().parse(command.operationId) });
  await f.activities.prepareNativeRecoveryFiles({
    planId,
    operationId: z.uuid().parse(command.operationId),
  });
  const detail = await f.service.detail(f.prior.actor, planId);
  onPrepared?.(detail);
  const approval = await f.service.apply(
    f.prior.actor,
    crypto.randomUUID(),
    planId,
    {
      expectedVersion: detail.version,
      planHash: z.string().parse(detail.planHash),
      recoveryEpoch: 2,
      runtimeVersion,
      acknowledgePhysicalOwnershipOnly: true,
      acknowledgeRecoveryHolds: true,
      acknowledgeSubtitlePolicies: true,
    },
  );
  await f.observe({
    planId,
    operationId: z.uuid().parse(approval.operationId),
  });
  await f.activities.applyNativeRecoveryFiles({
    planId,
    operationId: z.uuid().parse(approval.operationId),
  });
  return { planId, detail };
}
