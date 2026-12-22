import { assertDefaultFileEdition } from "#automation/files/editions/guard.ts";
import { assertPublicationUnfenced } from "#automation/publication-proof/fence.ts";
import { defaultIntent, defaultScope } from "#shared/editions/scope.ts";
import { targetWhere } from "#infrastructure/editions/targets.ts";
import { z } from "zod";
import { RETENTION_DEFAULTS } from "#domain/retention.ts";
import {
  FileGuardError,
  GenerationsSchema,
  type FilePlanEntry,
  type Transaction,
  type FileContext,
  now,
} from "./types.ts";
import { assertOwnerRemoval } from "./owner-removal.ts";
import { assertAcquisitionIdentity } from "./acquisition-identity/guard.ts";
import { assertLegacySubmissionSponsor } from "#infrastructure/acquisition-identity/sponsor.ts";
import type { AcquisitionAccess } from "#infrastructure/acquisition-identity/sponsor.ts";
import { managedSeriesIdentity } from "#shared/acquisition/library-management.ts";
import { MediaError } from "#application/errors.ts";
import { lockDefaultMedia } from "#infrastructure/runtime/default-edition.ts";
import {
  lockRuntimeAuthority,
  recordsAuthorized,
} from "#infrastructure/runtime/authority.ts";
import {
  effectiveRequestWhere,
  retentionRequestWhere,
  lockEffectiveRequests,
} from "#infrastructure/request-claims.ts";
import { householdRetentionState } from "#infrastructure/request-interest/protection.ts";
import { removalNoticeAcceptance } from "#infrastructure/request-interest/notice-proof.ts";

export async function lockMedia(
  tx: Transaction,
  mediaIds: readonly string[],
): Promise<void> {
  if (mediaIds.length === 0) throw new FileGuardError("coverage_missing");
  try {
    await lockDefaultMedia(tx, mediaIds);
  } catch (error) {
    if (error instanceof MediaError) throw new FileGuardError(error.code);
    throw error;
  }
}

export async function assertRuntime(
  tx: Transaction,
  recoveryEpoch: number,
): Promise<void> {
  if (!(await lockRuntimeAuthority(tx, recoveryEpoch)))
    throw new FileGuardError("runtime_protected");
}

export async function assertPredecessorCoverageAuthorized(
  tx: Transaction,
  entry: Pick<FilePlanEntry, "mediaIds" | "previousAssetId">,
  epoch: number,
): Promise<void> {
  if (
    !(await recordsAuthorized(tx, {
      epoch,
      mediaIds: entry.mediaIds,
      assetIds: entry.previousAssetId === null ? [] : [entry.previousAssetId],
    }))
  )
    throw new FileGuardError("record_ownership_unconfirmed");
  const coverage = await tx.assetCoverage.findMany({
    where: {
      mediaId: { in: entry.mediaIds },
      edition: "default",
      current: true,
    },
  });
  if (coverage.some((item) => item.assetId !== entry.previousAssetId))
    throw new FileGuardError("recovery_asset_changed");
}

export async function assertAcquisition(
  tx: Transaction,
  attemptId: string,
  authority: AcquisitionAccess = {},
) {
  const attempt = await tx.acquisitionAttempt.findUniqueOrThrow({
    where: { id: attemptId },
    include: { reservations: true },
  });
  const epoch = z
    .object({ recoveryEpoch: z.number().int() })
    .parse(attempt).recoveryEpoch;
  await assertPublicationUnfenced(
    tx,
    attempt.mediaIds,
    [],
    authority.seriesPackPublicationAttemptId,
  );
  if (
    attempt.edition !== "default" ||
    attempt.reservations.some((row) => row.edition !== "default")
  )
    throw new FileGuardError("edition_not_available");
  await lockEffectiveRequests(tx, attempt.mediaIds);
  await assertRuntime(tx, epoch);
  if (attempt.state !== "imported") {
    try {
      await assertLegacySubmissionSponsor(tx, attempt, authority);
    } catch (error) {
      if (error instanceof MediaError) throw new FileGuardError(error.code);
      throw error;
    }
  }
  const generations = GenerationsSchema.parse(attempt.generations);
  const intents = await tx.mediaIntent.findMany({
    where: { edition: "default", mediaId: { in: attempt.mediaIds } },
  });
  if (
    intents.length !== attempt.mediaIds.length ||
    intents.some(
      (intent) =>
        !intent.desiredPresence ||
        intent.automationEpoch !== epoch ||
        intent.generation !== generations[intent.mediaId],
    )
  )
    throw new FileGuardError("intent_obsolete");
  const claimed = await tx.mediaRequest.findMany({
    where: { ...effectiveRequestWhere, mediaId: { in: attempt.mediaIds } },
    select: { mediaId: true },
  });
  if (
    managedSeriesIdentity(attempt.identityEvidence) === null &&
    attempt.mediaIds.some(
      (mediaId) => !claimed.some((request) => request.mediaId === mediaId),
    )
  )
    throw new FileGuardError("request_obsolete");
  if (
    attempt.reservations.length !== attempt.mediaIds.length ||
    attempt.reservations.some(
      (reservation) =>
        reservation.generation !== generations[reservation.mediaId],
    )
  )
    throw new FileGuardError("reservation_obsolete");
  if (["failed", "cancelled", "obsolete"].includes(attempt.state))
    throw new FileGuardError("attempt_obsolete");
  await assertAcquisitionIdentity(tx, attempt, authority);
}

export async function assertRetention(input: {
  tx: Transaction;
  context: FileContext;
  decisionId: string;
  mediaIds: readonly string[];
  generations: Readonly<Record<string, number>>;
  purge: boolean;
}): Promise<void> {
  const { tx, context } = input;
  await assertPublicationUnfenced(tx, input.mediaIds);
  await lockEffectiveRequests(tx, input.mediaIds);
  const decision = await tx.retentionDecision.findUniqueOrThrow({
    where: { id: input.decisionId },
  });
  assertDefaultFileEdition(decision.edition);
  if (decision.state !== (input.purge ? "quarantined" : "grace_period"))
    throw new FileGuardError("decision_obsolete");
  const evidence = z
    .object({
      authorizedAt: z.iso.datetime(),
      activePlayback: z.literal(false),
      recoveryEpoch: z.number().int(),
      warningEventId: z.string().optional(),
      ownerOverride: z.unknown().optional(),
    })
    .safeParse(decision.evidence);
  if (!evidence.success) throw new FileGuardError("evidence_missing");
  const timestamp = now(context).getTime();
  assertRetentionAge(timestamp, evidence.data.authorizedAt);
  await assertRuntime(tx, evidence.data.recoveryEpoch);
  await assertRetentionAuthority(
    tx,
    input.mediaIds,
    evidence.data.recoveryEpoch,
  );
  const due = input.purge ? decision.purgeAfter : decision.graceUntil;
  if (due === null || due.getTime() > timestamp)
    throw new FileGuardError("retention_not_due");
  if (input.purge) assertQuarantineElapsed(decision.quarantinedAt, timestamp);
  if (input.generations[decision.mediaId] !== decision.generation)
    throw new FileGuardError("decision_obsolete");
  if (evidence.data.ownerOverride !== undefined) {
    await assertOwnerRemoval({
      tx,
      evidence: evidence.data.ownerOverride,
      mediaIds: input.mediaIds,
      purge: input.purge,
    });
    return;
  }
  if (evidence.data.warningEventId === undefined)
    throw new FileGuardError("warning_unconfirmed");
  if (input.mediaIds.length === 0) throw new FileGuardError("coverage_missing");
  for (const mediaId of input.mediaIds) {
    const warning =
      mediaId === decision.mediaId
        ? {
            warningEventId: evidence.data.warningEventId,
            acceptedAt: decision.warningAcceptedAt,
          }
        : await coveredWarning({ ...input, mediaId, timestamp });
    assertWarningGrace(warning.acceptedAt, timestamp);
    await assertRetentionItem({
      tx,
      mediaId,
      generations: input.generations,
      timestamp,
      warningEventId: warning.warningEventId,
    });
  }
}

function assertWarningGrace(acceptedAt: Date | null, timestamp: number) {
  if (acceptedAt === null || timestamp - acceptedAt.getTime() < 7 * 86_400_000)
    throw new FileGuardError("warning_grace_incomplete");
}

function assertRetentionAge(timestamp: number, authorizedAt: string) {
  const age = timestamp - Date.parse(authorizedAt);
  if (age < 0 || age > 60_000) throw new FileGuardError("evidence_stale");
}

async function assertRetentionAuthority(
  tx: Transaction,
  mediaIds: readonly string[],
  epoch: number,
): Promise<void> {
  if (
    !(await recordsAuthorized(tx, {
      epoch,
      mediaIds,
    }))
  )
    throw new FileGuardError("record_ownership_unconfirmed");
}

function assertQuarantineElapsed(
  quarantinedAt: Date | null,
  timestamp: number,
): void {
  if (
    quarantinedAt === null ||
    timestamp - quarantinedAt.getTime() < 7 * 86_400_000
  )
    throw new FileGuardError("quarantine_incomplete");
}

async function coveredWarning(input: {
  tx: Transaction;
  mediaId: string;
  generations: Readonly<Record<string, number>>;
  timestamp: number;
  purge: boolean;
}) {
  const { tx, mediaId, timestamp } = input;
  const generation = input.generations[mediaId];
  if (generation === undefined) throw new FileGuardError("coverage_missing");
  const covered = await tx.retentionDecision.findFirst({
    where: {
      edition: "default",
      mediaId,
      generation,
      state: input.purge ? "quarantined" : "grace_period",
    },
    orderBy: { createdAt: "desc" },
  });
  const coveredDue = input.purge ? covered?.purgeAfter : covered?.graceUntil;
  if (
    coveredDue === undefined ||
    coveredDue === null ||
    coveredDue.getTime() > timestamp
  )
    throw new FileGuardError("covered_media_protected");
  const proof = z
    .object({ warningEventId: z.string() })
    .safeParse(covered?.evidence);
  if (!proof.success) throw new FileGuardError("warning_unconfirmed");
  return {
    warningEventId: proof.data.warningEventId,
    acceptedAt: covered?.warningAcceptedAt ?? null,
  };
}

async function assertRetentionItem(input: {
  tx: Transaction;
  mediaId: string;
  generations: Readonly<Record<string, number>>;
  timestamp: number;
  warningEventId: string;
}) {
  const { tx, mediaId, generations, timestamp } = input;
  const household = await householdRetentionState(tx, mediaId);
  if (household.reason !== null) throw new FileGuardError(household.reason);
  const item = await tx.mediaItem.findUniqueOrThrow({
    where: { id: mediaId },
    include: {
      intents: { where: { edition: "default" } },
      holds: { where: { edition: "default" } },
      requests: {
        where: retentionRequestWhere,
        include: { user: true },
      },
    },
  });
  if (defaultIntent(item.intents)?.generation !== generations[mediaId])
    throw new FileGuardError("intent_obsolete");
  const requesters = household.recipients;
  if (requesters.length === 0)
    throw new FileGuardError("owner_only_or_unclaimed");
  for (const requester of requesters) {
    const watch = await tx.watchState.findUnique({
      where: {
        userId_mediaId_edition: {
          userId: requester.userId,
          mediaId,
          edition: "default",
        },
      },
    });
    if (
      watch === null ||
      watch.observedAt.getTime() > timestamp ||
      timestamp - watch.observedAt.getTime() >
        RETENTION_DEFAULTS.maximumWatchAgeMs
    )
      throw new FileGuardError("watch_unconfirmed");
    await assertRemovalNoticeAccepted(tx, {
      eventId: input.warningEventId,
      userId: requester.userId,
      mediaId,
      timestamp,
    });
  }
  const reservation = await tx.acquisitionReservation.findUnique({
    where: targetWhere(defaultScope(mediaId)),
  });
  if (reservation !== null) throw new FileGuardError("acquisition_active");
}

async function assertRemovalNoticeAccepted(
  tx: Transaction,
  input: {
    eventId: string;
    userId: string;
    mediaId: string;
    timestamp: number;
  },
): Promise<void> {
  const accepted = await tx.notificationDelivery.findFirst({
    where: {
      eventId: input.eventId,
      userId: input.userId,
      ...removalNoticeAcceptance(new Date(input.timestamp)),
      acceptedAt: { lte: new Date(input.timestamp - 7 * 86_400_000) },
      event: { mediaId: input.mediaId },
    },
  });
  if (accepted === null) throw new FileGuardError("warning_unconfirmed");
  if (accepted.channel === "in_app") return;
  if (accepted.reconciledAt === null)
    throw new Error(
      "Accepted warning lost its checked reconciliation timestamp",
    );
}
