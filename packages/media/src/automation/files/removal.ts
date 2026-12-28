import {
  FileGuardError,
  type FileContext,
  type RemovalEntry,
  type Transaction,
  now,
} from "./types.ts";
import { mirrorDefaultAvailability } from "#infrastructure/editions/availability.ts";
import { syncRootMediaAddedAt } from "#infrastructure/library/views/library-added.ts";
import { assertRetention, lockMedia } from "./guards.ts";
import { removalPlan, assertOwnedAsset } from "./removal-plan.ts";
import { advanceSubtitleBindings } from "./subtitle-lifecycle/ownership.ts";
import { closeAssetSubtitleOperations } from "#automation/subtitles/claims.ts";
import { fileOperations } from "./file-operations.ts";
import { z } from "zod";
import { lockEffectiveRequests } from "#infrastructure/request-claims.ts";
import { prepareRemovalProof } from "./content-proof.ts";
import { queueLifecycleNotifications } from "#automation/notifications/events.ts";
import {
  awaitRetentionFreshness,
  requireFreshRetentionStart,
} from "./retention-freshness.ts";
import {
  publicationActiveGuard,
  assertPublicationActive,
  publicationInvocation,
  requirePublicationExecution,
} from "#automation/publication-proof/invocation.ts";
import { lockRemovalAuthority } from "./plex-binding/locks.ts";
import { clearPlexBindingsForAsset } from "#infrastructure/plex-binding/store.ts";

type RemovalOptions = boolean | { purge: boolean };
function removalOptions(options: RemovalOptions) {
  return typeof options === "boolean"
    ? {
        purge: options,
      }
    : options;
}

export async function removeFiles(
  initialContext: FileContext,
  decisionId: string,
  operationId: string,
  options: RemovalOptions,
): Promise<void> {
  const { purge } = removalOptions(options);
  const execution = initialContext.publicationExecution?.();
  execution?.signal.throwIfAborted();
  const enabled = purge
    ? initialContext.enabled.purge
    : initialContext.enabled.quarantine;
  if (!(await enabled())) throw new FileGuardError("retention_disabled");
  const snapshot = await initialContext.db.$transaction(async (tx) => {
    const initial = await tx.retentionDecision.findUniqueOrThrow({
      where: { id: decisionId },
    });
    if (initial.edition !== "default")
      throw new FileGuardError("edition_not_available");
    await lockMedia(tx, [initial.mediaId]);
    const decision = await tx.retentionDecision.findUniqueOrThrow({
      where: { id: decisionId },
    });
    const completed = decision.state === (purge ? "purged" : "quarantined");
    if (!completed) {
      await lockEffectiveRequests(tx, [decision.mediaId]);
      requireFreshRetentionStart(initialContext, decision.evidence);
    }
    return {
      plan: await removalPlan(tx, initialContext, decisionId),
      ownerOverride:
        z
          .object({ ownerOverride: z.unknown().optional() })
          .parse(decision.evidence).ownerOverride !== undefined,
      completed,
      evidence: decision.evidence,
    };
  });
  const { plan } = snapshot;
  if (snapshot.completed) return;
  const invocation = publicationInvocation(
    initialContext,
    requirePublicationExecution(execution),
  );
  const assertOriginal = snapshot.ownerOverride
    ? undefined
    : () => {
        assertPublicationActive(invocation);
        requireFreshRetentionStart(invocation, snapshot.evidence);
      };
  assertOriginal?.();
  const mediaIds = [...new Set(plan.flatMap((entry) => entry.mediaIds))];
  const context = await prepareRemovalProof(invocation, plan);
  assertOriginal?.();
  await awaitRetentionFreshness(context, {
    decisionId,
    plan,
    purge,
    assertOriginal,
  });
  assertOriginal?.();
  const completeState = purge ? "purged" : "quarantined";
  const previousSubtitleState = purge ? "quarantined" : "installed";
  await context.db.$transaction(
    async (tx) => {
      await lockRemovalAuthority(tx, plan);
      const decision = await tx.retentionDecision.findUniqueOrThrow({
        where: { id: decisionId },
      });
      if (decision.state === completeState) return;
      const assertInvocationActive = publicationActiveGuard({
        ...context,
        execution: invocation.execution,
      });
      const assertEffectActive = () => {
        assertOriginal?.();
        assertInvocationActive();
      };
      for (const entry of plan) {
        await removeAuthorizedEntry(context, entry, {
          authorization: {
            tx,
            context,
            decisionId,
            mediaIds: entry.mediaIds,
            generations: entry.generations,
            purge,
          },
          operationId,
          enabled,
          assertActive: assertEffectActive,
        });
      }
      await commitRemovalEntries(tx, {
        plan,
        purge,
        completeState,
        previousSubtitleState,
      });
      const timestamp = now(context);
      await tx.retentionDecision.updateMany({
        where: {
          mediaId: { in: mediaIds },
          edition: "default",
          state: purge ? "quarantined" : "grace_period",
        },
        data: {
          state: completeState,
          manifest: { assets: plan },
          version: { increment: 1 },
          ...(purge
            ? {}
            : {
                quarantinedAt: timestamp,
                purgeAfter: new Date(timestamp.getTime() + 7 * 86_400_000),
              }),
        },
      });
      if (purge) {
        for (const entry of plan) {
          await clearPlexBindingsForAsset(tx, entry.assetId);
        }
      }
      await tx.mediaItem.updateMany({
        where: { id: { in: mediaIds } },
        data: {
          availability: purge ? "removed" : "quarantined",
          version: { increment: 1 },
        },
      });
      await mirrorDefaultAvailability(
        tx,
        mediaIds,
        purge ? "removed" : "quarantined",
      );
      const intents = await tx.mediaIntent.findMany({
        where: { mediaId: { in: mediaIds }, edition: "default" },
      });
      await queueLifecycleNotifications(tx, {
        key: `retention:${decisionId}:${completeState}`,
        kind: purge ? "files_purged" : "files_quarantined",
        items: intents.map((intent) => ({
          mediaId: intent.mediaId,
          generation: intent.generation,
          decisionId,
        })),
      });
      assertEffectActive();
    },
    { timeout: 30_000, maxWait: 30_000 },
  );
}

export async function commitRemovalEntries(
  tx: Transaction,
  input: {
    plan: readonly RemovalEntry[];
    purge: boolean;
    completeState: "purged" | "quarantined";
    previousSubtitleState: "quarantined" | "installed";
  },
) {
  for (const entry of input.plan) {
    await tx.libraryAsset.update({
      where: { id: entry.assetId },
      data: { state: input.completeState, version: { increment: 1 } },
    });
    await advanceSubtitleBindings(tx, {
      assetId: entry.assetId,
      checksum: entry.checksum,
      fromVersion: entry.assetVersion + (input.purge ? 1 : 0),
      toVersion: entry.assetVersion + (input.purge ? 2 : 1),
      fromState: input.previousSubtitleState,
      sidecarIds: entry.sidecars.map((item) => item.subtitleId),
      state: input.completeState,
    });
    await closeAssetSubtitleOperations(
      tx,
      entry.assetId,
      input.purge ? "asset_purged" : "asset_quarantined",
    );
    if (input.purge)
      await tx.assetCoverage.updateMany({
        where: { assetId: entry.assetId },
        data: { current: false },
      });
  }
  if (input.purge) {
    await syncRootMediaAddedAt(
      tx,
      input.plan.flatMap((entry) => entry.mediaIds),
    );
  }
}

async function removeAuthorizedEntry(
  context: FileContext,
  entry: RemovalEntry,
  input: {
    authorization: Parameters<typeof assertRetention>[0];
    operationId: string;
    enabled: () => Promise<boolean>;
    assertActive: () => void;
  },
): Promise<void> {
  const authorize = async () => {
    await context.checkpoint("retention-authorization");
    if (!(await input.enabled()))
      throw new FileGuardError("retention_disabled");
    await assertRetention(input.authorization);
    await assertOwnedAsset(
      input.authorization.tx,
      entry,
      input.authorization.purge ? "quarantined" : "published",
    );
    input.assertActive();
  };
  await authorize();
  const operations = fileOperations(
    context,
    context.roots[entry.libraryKind],
    authorize,
    input.assertActive,
  );
  await removeEntry(
    operations,
    entry,
    input.operationId,
    input.authorization.purge,
  );
}

export async function removeEntry(
  operations: ReturnType<typeof fileOperations>,
  entry: RemovalEntry,
  operationId: string,
  purge: boolean,
): Promise<void> {
  for (const file of [...entry.sidecars, entry]) {
    const descriptor = {
      operationId: `${operationId}-${purge ? "purge" : "quarantine"}-${file.quarantineId}`,
      quarantineId: file.quarantineId,
      libraryPath: file.libraryPath,
      sha256: file.checksum,
    };
    await (purge
      ? operations.purge(descriptor)
      : operations.quarantine(descriptor));
  }
}
