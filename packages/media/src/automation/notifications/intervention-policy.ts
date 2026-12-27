import { z } from "zod";
import type { Operation, Prisma } from "#generated/prisma/client.ts";
import type { Delivery } from "./recipient.ts";
import { identityHash } from "#infrastructure/acquisition-identity/snapshot.ts";

// Sweep commands have an idempotency key even when a request's sponsor
// supplies their userId. Interactive commands are queued by CommandBase.
export function automaticCommand(
  operation: Pick<Operation, "userId" | "idempotencyKey">,
) {
  return operation.userId === null || operation.idempotencyKey !== null;
}

export function interventionReason(operation: Pick<Operation, "result">) {
  return (
    z
      .object({ reason: z.string().nullish() })
      .nullable()
      .parse(operation.result)?.reason ?? null
  );
}

// Temporal also calls transient waits, renewed authority checks and interrupted
// attempts "reconciling". Their operation remains visible without paging anyone.
export const reviewReasons: readonly string[] = [
  "archive_transition_reconciliation_required",
  "identity_source_changed",
  "movie_file_operation_conflict",
  "movie_publication_reconciliation_required",
  "plex_identity_ambiguous",
  "plex_section_ambiguous",
  "published_asset_missing",
  "quality_profile_required",
  "reconciliation_required",
  "record_ownership_unconfirmed",
  "source_ownership_unproven",
  "storage_requires_review",
  "submission_outcome_unknown",
  "submission_ownership_unknown",
  "subtitle_browser_cleanup_requires_review",
  "subtitle_download_outcome_unknown",
  "subtitle_ownership_unconfirmed",
  "subtitle_path_requires_owner_review",
  "torrent_missing",
  "torrent_ownership_conflict",
  "torrent_policy_drift",
  "upgrade_exposure_file_conflict",
];

export function needsOwnerReview(status: string, reason: string | null) {
  return (
    status === "failed" ||
    (status === "reconciling" &&
      reason !== null &&
      reviewReasons.includes(reason))
  );
}

export function acquisitionCommand(operation: Operation) {
  return [
    "reconcile_media",
    "acquire_release",
    "acquire_subtitles",
    "install_subtitle",
  ].includes(operation.kind);
}

const ownerReconciliation = "owner-reconciliation:";

export function ownerInterventionKey(
  operation: Operation,
  scope: {
    attemptId: string | null;
    items: { mediaId: string; generation: number }[];
  },
) {
  return (
    ownerReconciliation +
    identityHash({
      ...scope,
      // Part of every stored key, so an open problem is not announced twice.
      epoch: 0,
      kind: operation.kind,
      targetId: operation.targetId,
      status: operation.status,
      reason: interventionReason(operation),
    })
  );
}

export async function interventionCurrent(
  tx: Prisma.TransactionClient,
  delivery: Delivery,
  batch: {
    operationId?: string | undefined;
    ownerOnly: boolean;
    items: unknown[];
  },
  titleCount: number,
) {
  if (
    !["acquisition_failed", "system_intervention"].includes(delivery.event.kind)
  )
    return true;
  if (batch.operationId === undefined) return false;
  const source = await tx.operation.findUniqueOrThrow({
    where: { id: batch.operationId },
  });
  if (!acquisitionCommand(source) || !automaticCommand(source)) return true;
  // Per-operation owner and requester events queued before coalescing must
  // never send as a backlog. Receipt observation bypasses message composition.
  return (
    batch.ownerOnly &&
    delivery.event.dedupeKey?.startsWith(ownerReconciliation) === true &&
    (titleCount > 0 || batch.items.length === 0) &&
    needsOwnerReview(source.status, interventionReason(source))
  );
}
