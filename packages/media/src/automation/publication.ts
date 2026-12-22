import { z } from "zod";
import type { MediaNetworkActivities } from "#shared/automation.ts";
import type { MediaAutomationContext } from "./context.ts";
import type { PlexExecution } from "#shared/plex-events/contract.ts";
import { PlexBindingProtection } from "#infrastructure/plex-binding/errors.ts";
import { upsertPlexBinding } from "#infrastructure/plex-binding/store.ts";
import { serializable } from "./store.ts";
import { verifiedPublicationItems } from "./publication/verified.ts";
import { findPublished, publicationSections } from "./publication/plex.ts";
import {
  isAcquisitionAlreadyPublished,
  publicationMatchesReceipt,
} from "./publication/receipt.ts";
import { assertPublicationCommitAuthority } from "./publication/fence.ts";
import { finalize } from "./publication/finalization.ts";
import { targetWhere } from "#infrastructure/editions/targets.ts";
import { mirrorDefaultAvailability } from "#infrastructure/editions/availability.ts";
import { defaultScope, assertDefaultEdition } from "#shared/editions/scope.ts";
import { requireActiveRuntime } from "./runtime.ts";
import { recordsAuthorized } from "#infrastructure/runtime/authority.ts";
import { recordVerifiedPublication } from "./reconciliation/upgrade-cleanup.ts";
import { publishRollback } from "./reconciliation/rollback-publication.ts";
import { queuePublicationNotifications } from "./notifications/events.ts";
import { queueSharedPublication } from "./notifications/shared.ts";
import { FilePlanSchema } from "./files/types.ts";
import { hasUpgradeOverlap } from "./files/paths/upgrade-overlap.ts";
import {
  publicationCoverageInclude,
  publicationLineageResolved,
  publicationGenerationMatches,
  samePublicationEvidence,
  assertDefaultPublicationCoverage,
} from "./reconciliation/publication-evidence.ts";

type PublicationActivities = Pick<
  MediaNetworkActivities,
  | "publishMediaToPlex"
  | "publishRolledBackMedia"
  | "publishRestoredMedia"
  | "finalizeMediaAcquisition"
>;

export function createPublicationActivities(
  context: MediaAutomationContext,
  execution: () => PlexExecution = context.plexBindingExecution,
): PublicationActivities {
  return {
    publishRolledBackMedia: async (input) => {
      const invocation = execution();
      invocation.signal.throwIfAborted();
      return publishRollback(context, input, (mediaIds, proof) =>
        publishCoverage(context, mediaIds, input.operationId, {
          ...proof,
          execution: invocation,
        }),
      );
    },
    async publishRestoredMedia(input) {
      const invocation = execution();
      invocation.signal.throwIfAborted();
      const intent = await context.db.mediaIntent.findUniqueOrThrow({
        where: targetWhere(defaultScope(input.mediaId)),
      });
      if (intent.generation !== input.generation)
        return { status: "blocked", reason: "intent_changed" };
      const operation = await context.db.operation.findUniqueOrThrow({
        where: { id: input.operationId },
      });
      const receipt = RestoreReceiptSchema.parse(
        operation.result,
      ).restoreReceipt;
      if (!receipt.mediaIds.includes(input.mediaId))
        throw new Error("Restore receipt does not cover requested media");
      const decision = await context.db.retentionDecision.findUniqueOrThrow({
        where: { id: receipt.decisionId },
      });
      assertDefaultEdition(decision.edition);
      const runtime = await requireActiveRuntime(context.db);
      return decision.state === "restored" &&
        runtime.active &&
        runtime.epoch === receipt.recoveryEpoch
        ? publishCoverage(context, receipt.mediaIds, input.operationId, {
            epoch: receipt.recoveryEpoch,
            receipt,
            execution: invocation,
          })
        : { status: "blocked", reason: "restore_evidence_obsolete" };
    },
    async publishMediaToPlex(input) {
      const invocation = execution();
      invocation.signal.throwIfAborted();
      const attempt = await context.db.acquisitionAttempt.findUniqueOrThrow({
        where: { id: input.attemptId },
      });
      assertDefaultEdition(attempt.edition);
      if (await isAcquisitionAlreadyPublished(context, attempt))
        return { status: "available", reason: null };
      return publishCoverage(context, attempt.mediaIds, input.operationId, {
        epoch: attempt.recoveryEpoch,
        notificationAttemptId: attempt.id,
        execution: invocation,
        ...(attempt.filePlan !== null &&
        hasUpgradeOverlap(FilePlanSchema.parse(attempt.filePlan))
          ? { upgradeOverlap: true as const }
          : {}),
        requiredGenerations: z
          .record(z.string(), z.number().int().nonnegative())
          .parse(attempt.generations),
      });
    },
    async finalizeMediaAcquisition(input) {
      await finalize(context, input.attemptId);
    },
  };
}

const RestoreReceiptSchema = z.object({
  restoreReceipt: z.object({
    decisionId: z.string(),
    mediaIds: z.array(z.string()).min(1),
    recoveryEpoch: z.number().int(),
    assets: z
      .array(
        z.object({
          assetId: z.string(),
          assetVersion: z.number().int(),
          checksum: z.string(),
        }),
      )
      .min(1),
  }),
});

type PublicationProof = {
  epoch: number;
  execution: PlexExecution;
  notificationAttemptId?: string;
  receipt?: Pick<
    z.infer<typeof RestoreReceiptSchema>["restoreReceipt"],
    "mediaIds" | "assets"
  >;
  requiredGenerations?: Readonly<Record<string, number>>;
  releaseAttemptId?: string;
  upgradeOverlap?: true;
};

export async function publishCoverage(
  context: MediaAutomationContext,
  mediaIds: string[],
  operationId: string,
  proof: PublicationProof,
): ReturnType<PublicationActivities["publishMediaToPlex"]> {
  try {
    return await publishCoverageChecked(context, mediaIds, operationId, proof);
  } catch (error) {
    if (
      proof.upgradeOverlap === true &&
      error instanceof PlexBindingProtection &&
      [
        "unsupported_media_parts",
        "ambiguous_item",
        "metadata_changed",
      ].includes(error.reason)
    )
      return { status: "waiting", reason: "upgrade_alias_scan_pending" };
    if (error instanceof PlexBindingProtection)
      return { status: "blocked", reason: error.reason };
    throw error;
  }
}

function publicationRuntimeReason(
  runtime: Awaited<ReturnType<typeof requireActiveRuntime>>,
  epoch: number,
): string | null {
  if (!runtime.active) return "runtime_observe";
  return runtime.epoch === epoch ? null : "recovery_epoch_changed";
}

async function loadValidatedCoverages(
  context: MediaAutomationContext,
  mediaIds: string[],
  epoch: number,
  proof: PublicationProof,
) {
  const coverages = await context.db.assetCoverage.findMany({
    where: { mediaId: { in: mediaIds }, current: true, edition: "default" },
    include: publicationCoverageInclude,
  });
  if (coverages.length === 0)
    return { status: "blocked" as const, reason: "published_asset_missing" };
  assertDefaultPublicationCoverage(coverages);
  if (coverages.some((coverage) => !publicationLineageResolved(coverage)))
    return { status: "blocked" as const, reason: "lineage_unresolved" };
  if (
    !(await recordsAuthorized(context.db, {
      epoch,
      mediaIds,
      assetIds: coverages.map((item) => item.assetId),
    }))
  )
    return {
      status: "blocked" as const,
      reason: "record_ownership_unconfirmed",
    };
  if (
    !coverages.every(
      (coverage) =>
        proof.requiredGenerations === undefined ||
        publicationGenerationMatches(coverage, proof.requiredGenerations),
    )
  )
    return { status: "blocked" as const, reason: "rollback_intent_changed" };
  if (!publicationMatchesReceipt(coverages, proof.receipt))
    return { status: "blocked" as const, reason: "restore_evidence_obsolete" };
  return { status: "ready" as const, coverages };
}

async function publishCoverageChecked(
  context: MediaAutomationContext,
  mediaIds: string[],
  operationId: string,
  proof: PublicationProof,
): ReturnType<PublicationActivities["publishMediaToPlex"]> {
  const invocation = proof.execution;
  invocation.signal.throwIfAborted();
  const runtime = await requireActiveRuntime(context.db);
  const runtimeReason = publicationRuntimeReason(runtime, proof.epoch);
  if (runtimeReason !== null)
    return { status: "blocked", reason: runtimeReason };
  const loaded = await loadValidatedCoverages(
    context,
    mediaIds,
    runtime.epoch,
    proof,
  );
  if (loaded.status === "blocked") return loaded;
  const { coverages } = loaded;
  const kind = coverages[0]?.media.kind === "movie" ? "movie" : "episode";
  const access = await context.plexAccess(kind === "movie" ? "movie" : "show");
  const sections = await publicationSections(context, kind, invocation.signal);
  const section = sections[0];
  if (section === undefined || sections.length !== 1)
    return { status: "blocked", reason: "plex_section_ambiguous" };
  if (access.sectionId !== section.key)
    throw new PlexBindingProtection("wrong_section");
  invocation.signal.throwIfAborted();
  await context.plex.refresh(section.key, invocation.signal);
  const uniquePaths = new Set(coverages.map((coverage) => coverage.asset.path));
  const items = await findPublished(context, {
    sectionId: section.key,
    kind,
    paths: uniquePaths,
    operationId,
    signal: invocation.signal,
    scope:
      proof.releaseAttemptId === undefined
        ? "publication"
        : `rollback:${proof.releaseAttemptId}`,
  });
  if (items.size !== uniquePaths.size)
    return { status: "waiting", reason: "plex_scan_pending" };
  const hydratedByKey = new Map<
    string,
    Awaited<ReturnType<typeof context.plex.metadata>>
  >();
  for (const list of items.values()) {
    for (const item of list) {
      if (hydratedByKey.has(item.ratingKey)) continue;
      invocation.signal.throwIfAborted();
      hydratedByKey.set(
        item.ratingKey,
        await context.plex.metadata(item.ratingKey, invocation.signal),
      );
    }
  }
  const hydratedItems = new Map(
    [...items.entries()].map(([filePath, list]) => [
      filePath,
      list.map((item) => hydratedByKey.get(item.ratingKey) ?? item),
    ]),
  );
  const { verified } = verifiedPublicationItems({
    coverages,
    items: hydratedItems,
  });
  const shared =
    proof.notificationAttemptId === undefined
      ? undefined
      : await context.sharedAnnouncements?.();
  invocation.signal.throwIfAborted();
  await serializable(context.db, async (tx) => {
    await assertPublicationCommitAuthority(tx, {
      epoch: runtime.epoch,
      mediaIds,
      assetIds: coverages.map((item) => item.assetId),
    });
    for (const snapshot of coverages) {
      const current = await tx.assetCoverage.findUniqueOrThrow({
        where: {
          assetId_mediaId: {
            assetId: snapshot.assetId,
            mediaId: snapshot.mediaId,
          },
        },
        include: publicationCoverageInclude,
      });
      if (!samePublicationEvidence(current, snapshot))
        throw new PlexBindingProtection("ownership_changed");
    }
    const verifiedAt = new Date();
    for (const entry of verified) {
      await tx.mediaItem.update({
        where: { id: entry.mediaId },
        data: {
          externalIds: {
            ...entry.externalIds,
            plexRatingKey: entry.ratingKey,
            plexSectionId: section.key,
          },
          availability: "available",
        },
      });
      await mirrorDefaultAvailability(tx, [entry.mediaId], "available");
      await upsertPlexBinding(tx, {
        mediaId: entry.mediaId,
        assetId: entry.assetId,
        serverMachineId: access.serverMachineId,
        sectionKey: section.key,
        ratingKey: entry.ratingKey,
        partKey: entry.partKey,
        filePath: entry.filePath,
        verifiedAt,
      });
    }
    await recordVerifiedPublication(
      tx,
      verified.map((entry) => entry.assetId),
      runtime.epoch,
    );
    if (proof.notificationAttemptId !== undefined) {
      await queuePublicationNotifications(tx, proof.notificationAttemptId);
      if (shared !== undefined)
        await queueSharedPublication(tx, proof.notificationAttemptId, shared);
    }
    if (proof.releaseAttemptId !== undefined)
      await tx.acquisitionReservation.deleteMany({
        where: { attemptId: proof.releaseAttemptId, edition: "default" },
      });
    invocation.signal.throwIfAborted();
  });
  return { status: "available", reason: null };
}
