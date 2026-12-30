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
  "needs_owner_review",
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

/** Whether a coordinator operation still holds an acquisition attempt against re-adoption. */
export function isHoldingCoordinator(
  coordinator: Pick<Operation, "status" | "result">,
): boolean {
  return (
    coordinator.status === "queued" ||
    coordinator.status === "running" ||
    (coordinator.status === "failed" &&
      interventionReason(coordinator) === "needs_owner_review")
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

/** Window within which owner interventions sharing `(kind, reason)` coalesce. */
export const INTERVENTION_BATCH_WINDOW_MS = 5 * 60_000;

export const InterventionBatchSchema = z.object({
  operationKind: z.string(),
  reason: z.string().nullable(),
  keys: z.array(z.string()),
  operationIds: z.array(z.string()),
});

export function interventionBatchPrefix(
  operationKind: string,
  reason: string | null,
  userId: string,
): string {
  const scopeHash = identityHash({ operationKind, reason });
  return `${ownerReconciliation}batch:${scopeHash}:recipient:${userId}:epoch:0:`;
}

export function ownerInterventionKey(
  operation: Pick<Operation, "kind" | "targetId" | "status" | "result">,
  scope: {
    items: readonly { mediaId: string }[];
  },
) {
  const mediaIds = [...new Set(scope.items.map((item) => item.mediaId))].sort();
  return (
    ownerReconciliation +
    identityHash({
      mediaIds,
      // Part of every stored key, so an open problem is not announced twice.
      epoch: 0,
      kind: operation.kind,
      targetId: operation.targetId,
      status: operation.status,
      reason: interventionReason(operation),
    })
  );
}

function sourceInterventionCurrent(
  source: Operation,
  delivery: Delivery,
  batch: { ownerOnly: boolean; items: unknown[] },
  titleCount: number,
): boolean {
  if (!automaticCommand(source)) return true;
  // Per-operation acquisition events queued before coalescing must never send
  // as a backlog. Receipt observation bypasses message composition.
  const validKey =
    !acquisitionCommand(source) ||
    delivery.event.dedupeKey?.startsWith(ownerReconciliation) === true;
  return (
    batch.ownerOnly &&
    validKey &&
    (titleCount > 0 || batch.items.length === 0) &&
    needsOwnerReview(source.status, interventionReason(source))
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
  const grouped = z
    .object({ interventionBatch: InterventionBatchSchema })
    .safeParse(delivery.event.payload);
  const operationIds = grouped.success
    ? grouped.data.interventionBatch.operationIds
    : batch.operationId === undefined
      ? []
      : [batch.operationId];
  if (operationIds.length === 0) return false;
  const sources = await tx.operation.findMany({
    where: { id: { in: operationIds } },
  });
  return sources.some((source) =>
    sourceInterventionCurrent(source, delivery, batch, titleCount),
  );
}
