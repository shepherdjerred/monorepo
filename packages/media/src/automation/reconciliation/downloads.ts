import { z } from "zod";
import { defaultScope } from "#shared/editions/scope.ts";
import { targetWhere } from "#infrastructure/editions/targets.ts";
import type { MediaAutomationContext } from "#automation/context.ts";
import path from "node:path";
import { queueOperation, serializable } from "#automation/store.ts";
import { queueIntervention } from "#automation/notifications/interventions.ts";
import { lockAcquisitionMedia } from "#infrastructure/acquisition-identity/locks.ts";
import { assertNoPendingSeriesPackPublicationV1 } from "#infrastructure/acquisition-identity/series-pack/publication/fence.ts";
import { effectiveRequestWhere } from "#infrastructure/request-claims.ts";
import { reconcileUnconfirmedSubmission } from "#automation/acquisition-management/recovery.ts";
import { acquisitionInvocation } from "#automation/acquisition-management/invocation.ts";
import { managedAttemptAuthority } from "#automation/acquisition-management/attempt.ts";
import { recordedAcquisitionIdentity } from "#shared/acquisition/recorded-identity.ts";
import { MediaError } from "#application/errors.ts";
import type { AcquisitionAttempt, Prisma } from "#generated/prisma/client.ts";
import { settleRedundantTransfer } from "#automation/transfer-recovery/settle.ts";
import {
  TORRENT_MAINTENANCE_CURSOR,
  sweepTorrentMaintenance,
} from "./torrent-maintenance.ts";

const MAX_ATTEMPT_RECOVERIES = 3;

const failedStatuses = new Set([
  "FAILED",
  "CANCELLED",
  "TERMINATED",
  "TIMED_OUT",
]);

export async function sweepDownloads(
  context: MediaAutomationContext,
  cursor: string | null,
) {
  if (cursor?.startsWith(TORRENT_MAINTENANCE_CURSOR) === true)
    return await sweepTorrentMaintenance(context, cursor);
  if (cursor === null) {
    await ((await context.gates.acquisition())
      ? settleRedundantTransfer(context)
      : settleUnstartedAcquisitionHolds(context.db));
  }
  const page = await sweepDownloadAttempts(context, cursor);
  if (page.nextCursor !== null) return page;
  const maintenance = await sweepTorrentMaintenance(context, null);
  return {
    processed: page.processed + maintenance.processed,
    nextCursor: maintenance.nextCursor,
  };
}

/**
 * Reconciling reconcile_media commands whose recorded reason is
 * acquisition_disabled and which never reserved an attempt. Other kinds stay
 * untouched. Completing them keeps that reason and retries no external write.
 */
export async function settleUnstartedAcquisitionHolds(
  db: MediaAutomationContext["db"],
): Promise<number> {
  return db.$executeRaw`
    UPDATE "Operation" AS operation
    SET status = 'completed'::"OperationStatus",
        result = COALESCE(operation.result, '{}'::jsonb) || jsonb_build_object('reason', 'acquisition_disabled'),
        "updatedAt" = NOW()
    WHERE operation.kind = 'reconcile_media'
      AND operation.status = 'reconciling'
      AND operation.result->>'reason' = 'acquisition_disabled'
      AND NOT EXISTS (
        SELECT 1 FROM "AcquisitionAttempt" AS attempt
        WHERE attempt."operationId" = operation.id
           OR attempt."coordinatorOperationId" = operation.id
      )
  `;
}

async function sweepDownloadAttempts(
  context: MediaAutomationContext,
  cursor: string | null,
) {
  const attempts = await context.db.acquisitionAttempt.findMany({
    where: {
      edition: "default",
      ...(cursor === null ? {} : { id: { gt: cursor } }),
      state: { notIn: ["completed", "obsolete", "rejected"] },
    },
    orderBy: { id: "asc" },
    // A movie's identity, uncertain-add reconciliation and terminal recovery
    // share this Activity's 100-record allowance. Continue before the next attempt.
    take: 1,
    include: { torrent: true },
  });
  for (const attempt of attempts) await sweepDownloadAttempt(context, attempt);
  return {
    processed: attempts.length,
    nextCursor: attempts.length === 1 ? (attempts.at(-1)?.id ?? null) : null,
  };
}

async function isRecoverableCompleted(
  context: MediaAutomationContext,
  observedAttempt: AcquisitionAttempt,
  coordinatorId: string,
): Promise<boolean> {
  if (observedAttempt.state === "cancelled") return false;
  const coordinator = await context.db.operation.findUnique({
    where: { id: coordinatorId },
    select: { status: true, result: true },
  });
  return (
    coordinator?.status === "completed" &&
    z
      .object({ reason: z.literal("intent_changed") })
      .safeParse(coordinator.result).success
  );
}

async function sweepDownloadAttempt(
  context: MediaAutomationContext,
  attempt: Prisma.AcquisitionAttemptGetPayload<{ include: { torrent: true } }>,
) {
  await reconcileUnconfirmedSubmission(context, attempt.id);
  const observedAttempt = await context.db.acquisitionAttempt.findUniqueOrThrow(
    { where: { id: attempt.id }, include: { torrent: true } },
  );
  if (observedAttempt.torrent !== null)
    await observeDownload(context, {
      ...observedAttempt.torrent,
      attemptId: attempt.id,
      operationId: attempt.operationId,
      sourcePath: path.join(context.downloadRoot, "media", attempt.id),
    });
  const coordinatorId = attempt.coordinatorOperationId ?? attempt.operationId;
  const recoverableCompleted = await isRecoverableCompleted(
    context,
    observedAttempt,
    coordinatorId,
  );
  const root = await context.describeWorkflow(
    `media-operation-${coordinatorId}`,
  );
  if (
    root === null ||
    (!failedStatuses.has(root.status) &&
      !(recoverableCompleted && root.status === "COMPLETED"))
  )
    return;
  const child = await context.describeWorkflow(`media-acquire-${attempt.id}`);
  if (
    child !== null &&
    child.status !== "COMPLETED" &&
    !failedStatuses.has(child.status)
  )
    return;
  // Missing history is only safe before any external effect could begin.
  if (child === null && observedAttempt.state !== "reserved") return;
  await recoverTerminalCoordinator(context, observedAttempt, {
    coordinatorId,
    rootRunId: root.runId,
    rootStatus: root.status,
    childRunId: child?.runId ?? "unstarted",
  });
}

async function recoverTerminalCoordinator(
  context: MediaAutomationContext,
  attempt: AcquisitionAttempt,
  terminal: {
    coordinatorId: string;
    rootRunId: string;
    rootStatus: string;
    childRunId: string;
  },
) {
  const identity = recordedAcquisitionIdentity(attempt.identityEvidence);
  const managed = identity?.schemaVersion === 4;
  const invocation = managed
    ? await acquisitionInvocation(context, { attemptId: attempt.id })
    : context;
  await serializable(context.db, async (tx) => {
    await lockAcquisitionMedia(tx, attempt.mediaIds);
    await assertNoPendingSeriesPackPublicationV1(tx, {
      mediaIds: attempt.mediaIds,
    });
    const current = await tx.acquisitionAttempt.findUniqueOrThrow({
      where: { id: attempt.id },
    });
    if (
      (current.coordinatorOperationId ?? current.operationId) !==
      terminal.coordinatorId
    )
      return;
    const priorRecoveries = await tx.operation.count({
      where: { idempotencyKey: { startsWith: `recover:${current.id}:` } },
    });
    if (priorRecoveries >= MAX_ATTEMPT_RECOVERIES) {
      await tx.operation.updateMany({
        where: { id: terminal.coordinatorId, status: { not: "reconciling" } },
        data: {
          status: "reconciling",
          result: { reason: "recovery_exhausted" },
        },
      });
      await queueIntervention(tx, terminal.coordinatorId);
      return;
    }
    const mediaId = current.mediaIds[0];
    if (mediaId === undefined)
      throw new Error("Acquisition has no media coverage");
    const intent = await tx.mediaIntent.findUniqueOrThrow({
      where: targetWhere(defaultScope(mediaId)),
    });
    await tx.operation.update({
      where: { id: terminal.coordinatorId },
      data: { status: "reconciling" },
    });
    await tx.applicationEvent.create({
      data: {
        mediaId,
        kind: "acquisition_coordinator_terminal",
        payload: {
          attemptId: current.id,
          operationId: terminal.coordinatorId,
          workflowRunId: terminal.rootRunId,
          status: terminal.rootStatus,
        },
      },
    });
    if (!intent.desiredPresence || !intent.monitoring) return;
    if (managed) {
      try {
        if (!(await managedAttemptAuthority(tx, invocation, current))) return;
      } catch (error) {
        if (
          !(error instanceof MediaError) ||
          error.code !== "library_management_unconfirmed"
        )
          throw error;
        return;
      }
    } else {
      const claims = await tx.mediaRequest.count({
        where: { mediaId, ...effectiveRequestWhere },
      });
      if (claims === 0) return;
    }
    await queueOperation(tx, {
      key: `recover:${current.id}:${terminal.rootRunId}:${terminal.childRunId}:0`,
      kind: "reconcile_media",
      targetId: mediaId,
      payload: { mediaId, generation: intent.generation },
    });
  });
}

async function observeDownload(
  context: MediaAutomationContext,
  torrent: {
    id: string;
    infoHash: string;
    owned: boolean;
    operationId: string;
    sourcePath: string | null;
    attemptId: string;
  },
) {
  if (!torrent.owned || torrent.sourcePath === null) return;
  await context.qbittorrent.login();
  const observed = await context.qbittorrent.observe(torrent.infoHash);
  if (observed === null) {
    await context.db.torrent.update({
      where: { id: torrent.id },
      data: { state: "missing", observedAt: new Date() },
    });
    return;
  }
  context.qbittorrent.validateOwnership(observed, {
    attemptId: torrent.attemptId,
    operationId: torrent.operationId,
    savePath: torrent.sourcePath,
  });
  const files =
    observed.progress === 1
      ? await context.qbittorrent.files(observed.hash)
      : [];
  await serializable(context.db, async (tx) => {
    await tx.torrent.update({
      where: { id: torrent.id },
      data: {
        observation: { torrent: observed, files },
        observedAt: new Date(),
      },
    });
    await queueOperation(tx, {
      key: `seed:${torrent.id}`,
      kind: "maintain_torrent",
      targetId: torrent.id,
      payload: { torrentId: torrent.id },
    });
  });
}
