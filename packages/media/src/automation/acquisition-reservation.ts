import {
  lockCanonicalMedia,
  lockDefaultScopes,
} from "#infrastructure/editions/locks.ts";
import { MediaError } from "#application/errors.ts";
import { reservationAuthority } from "./acquisition-management/reservation.ts";
import { reserveProviderUpgradeAllowed } from "./acquisition-management/provider-admission.ts";
import { defaultScope } from "#shared/editions/scope.ts";
import { mirrorDefaultAvailability } from "#infrastructure/editions/availability.ts";
import {
  readDefaultTarget,
  targetWhere,
} from "#infrastructure/editions/targets.ts";
import type {
  MediaIntent,
  Prisma,
  ReleaseCandidate,
} from "#generated/prisma/client.ts";
import { z } from "zod";
import type { MediaAutomationContext } from "./context.ts";
import { PublicReleaseAttributesSchema } from "#shared/api.ts";
import type {
  MediaOperation,
  MediaNetworkActivities,
} from "#shared/automation.ts";
import type { QualityProfile } from "#shared/contract.ts";
import { evaluateRelease } from "#domain/quality.ts";
import { serializable } from "./store.ts";
import {
  linkReplacement,
  claimableReservation,
  replacesReservation,
} from "./transfer-recovery/reservation.ts";
import { lockAcquisitionMedia } from "#infrastructure/acquisition-identity/locks.ts";
import { assertNoPendingSeriesPackPublicationV1 } from "#infrastructure/acquisition-identity/series-pack/publication/fence.ts";
import { lockEffectiveRequests } from "#infrastructure/request-claims.ts";
import {
  operationCoverage,
  acquisitionIdentity,
} from "#infrastructure/acquisition-identity/acquisition.ts";
import { assertAttemptIdentity } from "#infrastructure/acquisition-identity/authority.ts";
import { captureSponsorAuthority } from "#infrastructure/acquisition-identity/sponsor.ts";
import { candidateDigest } from "#infrastructure/acquisition-identity/snapshot.ts";
import { effectiveCandidate } from "#domain/acquisition-identity/effective.ts";
import { claimCoverage } from "./acquisition-management/reservation-coverage.ts";
import {
  assertRankedPackCoverage,
  recordRankedPackSelection,
  RankedCandidateUnavailable,
  type RankedPack,
} from "./acquisition-management/series-pack/ranked-selection.ts";
import { recordsOwned } from "#infrastructure/runtime/record-ownership.ts";
import {
  removeUnclaimedTargets,
  type ManualReservationOverride,
} from "./acquisition-management/selection-payload.ts";
import {
  capacityGuardEnabled,
  guardReservationCapacity,
} from "./capacity/admission.ts";
import { isHoldingCoordinator } from "./notifications/intervention-policy.ts";
const GenerationsSchema = z.record(z.string(), z.number().int().nonnegative());

type ReserveCandidateOptions = {
  releaseId: string;
  profile: QualityProfile;
  rankedPack?: RankedPack;
  manualOverride?: ManualReservationOverride;
};

export async function reserveCandidate(
  context: MediaAutomationContext,
  input: MediaOperation,
  options: ReserveCandidateOptions,
): Promise<string | null> {
  const proposed = await context.db.releaseCandidate.findUniqueOrThrow({
    where: { id: options.releaseId },
  });
  const proposedIds =
    options.rankedPack?.attributes.mediaIds ??
    (await operationCoverage(
      context.db,
      input.operationId,
      proposed,
      context.libraryManagement,
    ));
  const enforceCapacity = await capacityGuardEnabled(context);
  return serializable(context.db, async (tx) => {
    await lockCanonicalMedia(tx, proposedIds);
    await readDefaultTarget(tx, defaultScope(input.mediaId));
    const targets = await lockDefaultScopes(
      tx,
      proposedIds.map((id) => defaultScope(id)),
      { createMissing: true },
    );
    if (targets.some(({ target }) => target.lineage !== "resolved"))
      throw new MediaError(
        "lineage_unresolved",
        "Acquisition coverage requires canonical lineage",
        409,
      );
    const newTargetIds = new Set(
      targets
        .filter(({ existed }) => !existed)
        .map(({ target }) => target.mediaId),
    );
    const result = await reserveLockedCandidate(tx, context, {
      ...options,
      rankedPack: options.rankedPack,
      input,
      proposed,
      proposedIds,
      newTargetIds,
      enforceCapacity,
    });
    if (result === null) await removeUnclaimedTargets(tx, newTargetIds);
    return result;
  });
}

type ReserveLockedOptions = ReserveCandidateOptions & {
  rankedPack: RankedPack;
  input: MediaOperation;
  proposed: ReleaseCandidate;
  proposedIds: string[];
  newTargetIds: ReadonlySet<string>;
  enforceCapacity: boolean;
};

async function reserveLockedCandidate(
  tx: Prisma.TransactionClient,
  context: MediaAutomationContext,
  options: ReserveLockedOptions,
): Promise<string | null> {
  const { input, releaseId, profile, proposed, proposedIds, newTargetIds } =
    options;
  const { rankedPack, manualOverride, enforceCapacity } = options;
  await lockEffectiveRequests(tx, proposedIds);
  await assertNoPendingSeriesPackPublicationV1(tx, { mediaIds: proposedIds });
  const mediaItem = await tx.mediaItem.update({
    where: { id: input.mediaId },
    data: { version: { increment: 1 } },
    select: { kind: true },
  });
  const intent = await tx.mediaIntent.findUniqueOrThrow({
    where: targetWhere(defaultScope(input.mediaId)),
  });
  if (!reservationTargetCurrent(intent, input.generation, profile.id))
    return null;
  const existing = await claimableReservation(tx, context, options);
  if (existing === false) return null;
  await assertRankedPackCoverage(tx, rankedPack, {
    mediaIds: proposedIds,
    profileId: profile.id,
    newTargetIds,
  });
  const authority = await reservationAuthority(tx, context, {
    mediaId: input.mediaId,
    mediaIds: proposedIds,
  });
  if (authority === null)
    return declineRankedCandidate(rankedPack, "Authority changed");
  await recordRankedPackSelection(tx, context, input, rankedPack);
  const sponsor = authority.sponsor;
  const identity = await reservationIdentity(tx, context, proposed, {
    operationId: input.operationId,
    sponsorRequestId: sponsor?.id ?? null,
    ...(authority.kind === "library" ? { management: authority.proof } : {}),
    mediaIds: proposedIds,
  });
  await tx.$queryRaw`SELECT id FROM "ReleaseCandidate" WHERE id = ${releaseId} FOR SHARE`;
  const release = await tx.releaseCandidate.findUniqueOrThrow({
    where: { id: releaseId },
  });
  if (
    identity !== null &&
    candidateDigest(release) !== identity.source.candidateDigest
  )
    return declineRankedCandidate(rankedPack, "Candidate source changed");
  const mediaIds = [...new Set(identity?.coverage ?? release.mediaIds)].sort();
  if (
    !(await reserveProviderUpgradeAllowed(
      context,
      {
        release,
        identity,
        profile,
        mediaIds,
        mediaId: input.mediaId,
        ...manualOverride,
      },
      tx,
    ))
  )
    return declineRankedCandidate(
      rankedPack,
      "Candidate is no longer eligible",
    );
  if (!mediaIds.includes(input.mediaId))
    throw new Error("Candidate coverage omitted requested media");
  const generations = await claimCoverage(tx, {
    mediaIds,
    primaryId: input.mediaId,
    sponsor,
    profileId: profile.id,
    newTargetIds,
  });
  if (generations === null)
    return declineRankedCandidate(
      rankedPack,
      "Candidate coverage cannot be claimed",
    );
  await guardReservationCapacity(tx, {
    enabled: enforceCapacity,
    mediaKind: mediaItem.kind,
    releaseAttributes: release.attributes,
    now: context.now,
  });
  const attempt = await tx.acquisitionAttempt.create({
    data: {
      releaseId,
      sponsorRequestId: sponsor?.id ?? null,
      variant: intent.variant,
      mediaIds,
      generations,
      state: "reserved",
      operationId: input.operationId,
      coordinatorOperationId: input.operationId,
      ...(identity === null
        ? {}
        : { identityEvidence: z.record(z.string(), z.json()).parse(identity) }),
      failure: { profileId: profile.id, profileVersion: profile.version },
      reservations: {
        create: mediaIds.map((mediaId) => ({
          mediaId,
          generation: z.number().parse(generations[mediaId]),
        })),
      },
    },
  });
  await linkReplacement(tx, existing, attempt.id);
  await tx.operation.update({
    where: { id: input.operationId },
    data: { status: "running" },
  });
  await tx.mediaItem.update({
    where: { id: input.mediaId },
    data: { availability: "searching" },
  });
  await mirrorDefaultAvailability(tx, [input.mediaId], "searching");
  return attempt.id;
}

function declineRankedCandidate(rankedPack: RankedPack, reason: string) {
  // Throw inside the transaction so both the selection and any new target
  // rows are rolled back before the coordinator considers another source.
  if (rankedPack !== undefined) throw new RankedCandidateUnavailable(reason);
  return null;
}

function reservationTargetCurrent(
  intent: MediaIntent,
  generation: number,
  profileId: string,
) {
  return (
    intent.generation === generation &&
    intent.desiredPresence &&
    intent.monitoring &&
    intent.profileId === profileId
  );
}

async function reservationIdentity(
  tx: Prisma.TransactionClient,
  context: MediaAutomationContext,
  release: Parameters<typeof acquisitionIdentity>[1],
  input: Parameters<typeof acquisitionIdentity>[2],
) {
  const authority = {
    ...input,
    libraryManagement: context.libraryManagement,
    ...(context.serverMachineId === undefined
      ? {}
      : { serverMachineId: context.serverMachineId }),
  };
  if (release.sourceEvidence === null)
    await captureSponsorAuthority(tx, {
      ...authority,
      sponsorRequestId: z.uuid().parse(input.sponsorRequestId),
    });
  return await acquisitionIdentity(tx, release, authority);
}

export async function adoptReservation(
  context: MediaAutomationContext,
  input: MediaOperation,
  profile: QualityProfile,
): Promise<Awaited<
  ReturnType<MediaNetworkActivities["reconcileMediaIntent"]>
> | null> {
  const target = targetWhere(defaultScope(input.mediaId));
  const snapshot = await context.db.acquisitionReservation.findUnique({
    where: target,
    include: { attempt: true },
  });
  if (
    snapshot === null ||
    (await replacesReservation(
      context.db,
      snapshot.attemptId,
      input.operationId,
    ))
  )
    return null;
  const mediaIds = snapshot.attempt.mediaIds;
  return serializable(context.db, async (tx) => {
    await lockAcquisitionMedia(tx, mediaIds);
    await assertNoPendingSeriesPackPublicationV1(tx, { mediaIds });
    await lockEffectiveRequests(tx, mediaIds);
    const reservation = await tx.acquisitionReservation.findUnique({
      where: target,
      include: { attempt: { include: { release: true } } },
    });
    if (reservation === null) return null;
    const { attempt } = reservation;
    if (
      reservation.attemptId !== snapshot.attemptId ||
      !(await recordsOwned(tx, { mediaIds: attempt.mediaIds }))
    )
      return {
        status: "blocked",
        attemptId: null,
        reason: "record_ownership_unconfirmed",
      };
    const waiting = {
      status: "waiting" as const,
      attemptId: null,
      reason: "existing_acquisition",
    };
    const identity = await assertAttemptIdentity(
      tx,
      attempt,
      {
        serverMachineId: context.serverMachineId,
        libraryManagement: context.libraryManagement,
      },
      "resume_recorded_submission",
    );
    const { release } = attempt;
    const rawAttributes = {
      id: release.id,
      providerId: release.providerId,
      title: release.title,
      ...PublicReleaseAttributesSchema.parse(release.attributes),
    };
    const attributes =
      identity === null
        ? rawAttributes
        : effectiveCandidate(rawAttributes, identity);
    const evaluation = evaluateRelease(
      attributes,
      profile,
      [input.mediaId],
      "listing",
    );
    if (!evaluation.accepted) return waiting;
    const generations = GenerationsSchema.parse(attempt.generations);
    await tx.acquisitionReservation.update({
      where: target,
      data: { generation: input.generation },
    });
    await tx.acquisitionAttempt.update({
      where: { id: reservation.attemptId },
      data: {
        generations: { ...generations, [input.mediaId]: input.generation },
        failure: {
          ...z.record(z.string(), z.json()).parse(attempt.failure ?? {}),
          profileId: profile.id,
          profileVersion: profile.version,
        },
      },
    });
    const coordinatorId = attempt.coordinatorOperationId ?? attempt.operationId;
    if (
      coordinatorId !== input.operationId &&
      isHoldingCoordinator(
        await tx.operation.findUniqueOrThrow({ where: { id: coordinatorId } }),
      )
    )
      return waiting;
    await tx.acquisitionAttempt.update({
      where: { id: reservation.attemptId },
      data: { coordinatorOperationId: input.operationId },
    });
    await tx.operation.update({
      where: { id: input.operationId },
      data: { status: "running" },
    });
    return {
      status: "acquire",
      attemptId: reservation.attemptId,
      reason: "resume_existing_acquisition",
    };
  });
}
