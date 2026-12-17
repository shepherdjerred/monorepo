import {
  lockCanonicalMedia,
  lockDefaultScopes,
} from "#infrastructure/editions/locks.ts";
import { MediaError } from "#application/errors.ts";
import { assertNoExternalLibrary } from "#infrastructure/external-library/protection.ts";
import { networkMovieAccess } from "./editions/access.ts";
import { assertAttemptMovieChoice } from "./editions/choice.ts";
import {
  reservationAuthority,
  reservationMovieChoice,
} from "./acquisition-management/reservation.ts";
import { reserveProviderUpgradeAllowed } from "./acquisition-management/provider-admission.ts";
import { bindPlexTransactionDeadline } from "#infrastructure/plex-binding/freshness.ts";
import type { MovieChoiceAccess } from "#infrastructure/movie-editions/access.ts";
import { defaultScope } from "#shared/editions/scope.ts";
import { mirrorDefaultAvailability } from "#infrastructure/editions/availability.ts";
import {
  readDefaultTarget,
  targetWhere,
} from "#infrastructure/editions/targets.ts";
import type { Prisma, ReleaseCandidate } from "#generated/prisma/client.ts";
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
import { assertNoPublicationCompensationFence } from "#infrastructure/native-compensation/fence.ts";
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
import {
  lockRuntimeAuthority,
  recordsAuthorized,
} from "#infrastructure/handoff/authority.ts";
const GenerationsSchema = z.record(z.string(), z.number().int().nonnegative());
export async function reserveCandidate(
  context: MediaAutomationContext,
  input: MediaOperation,
  options: {
    releaseId: string;
    profile: QualityProfile;
    epoch: number;
    rankedPack?: RankedPack;
  },
): Promise<string | null> {
  const { releaseId, profile, epoch, rankedPack } = options;
  const proposed = await context.db.releaseCandidate.findUniqueOrThrow({
    where: { id: releaseId },
  });
  const proposedIds =
    rankedPack?.attributes.mediaIds ??
    (await operationCoverage(
      context.db,
      input.operationId,
      proposed,
      context.libraryManagement,
    ));
  const movieAccess = await networkMovieAccess(context, proposedIds);
  return serializable(context.db, async (tx) => {
    await lockCanonicalMedia(tx, proposedIds);
    await assertNoExternalLibrary(tx, proposedIds);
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
      input,
      releaseId,
      profile,
      epoch,
      proposed,
      proposedIds,
      newTargetIds,
      movieAccess,
      rankedPack,
    });
    if (result === null) await removeUnclaimedTargets(tx, newTargetIds);
    return result;
  });
}

async function removeUnclaimedTargets(
  tx: Prisma.TransactionClient,
  ids: ReadonlySet<string>,
): Promise<void> {
  if (ids.size === 0) return;
  const removed = await tx.mediaIntent.deleteMany({
    where: {
      mediaId: { in: [...ids] },
      edition: "default",
      generation: 0,
      version: 0,
      automationEpoch: -1,
      desiredPresence: false,
      monitoring: false,
      profileId: null,
      intentionallyRemovedAt: null,
    },
  });
  if (removed.count !== ids.size)
    throw new Error("Fresh reservation target changed before cleanup");
}

async function reserveLockedCandidate(
  tx: Prisma.TransactionClient,
  context: MediaAutomationContext,
  options: {
    input: MediaOperation;
    releaseId: string;
    profile: QualityProfile;
    epoch: number;
    proposed: ReleaseCandidate;
    proposedIds: string[];
    newTargetIds: ReadonlySet<string>;
    movieAccess: MovieChoiceAccess | undefined;
    rankedPack: RankedPack;
  },
): Promise<string | null> {
  const {
    input,
    releaseId,
    profile,
    epoch,
    proposed,
    proposedIds,
    newTargetIds,
    rankedPack,
  } = options;
  await lockEffectiveRequests(tx, proposedIds);
  await assertNoPublicationCompensationFence(tx, { mediaIds: proposedIds });
  if (!(await lockRuntimeAuthority(tx, epoch))) return null;
  await tx.mediaItem.update({
    where: { id: input.mediaId },
    data: { version: { increment: 1 } },
  });
  const intent = await tx.mediaIntent.findUniqueOrThrow({
    where: targetWhere(defaultScope(input.mediaId)),
  });
  if (
    !reservationTargetCurrent(intent, {
      generation: input.generation,
      epoch,
      profileId: profile.id,
    })
  )
    return null;
  const existing = await claimableReservation(tx, context, options);
  if (existing === false) return null;
  await assertRankedPackCoverage(tx, rankedPack, {
    mediaIds: proposedIds,
    profileId: profile.id,
    epoch,
    newTargetIds,
  });
  const authority = await reservationAuthority(tx, context, {
    mediaId: input.mediaId,
    mediaIds: proposedIds,
    epoch,
    movieAccess: options.movieAccess,
  });
  if (authority === null)
    return declineRankedCandidate(rankedPack, "Authority changed");
  if (authority.kind === "library")
    await bindPlexTransactionDeadline(tx, authority.freshness);
  await recordRankedPackSelection(tx, context, input, rankedPack);
  const sponsor = authority.sponsor;
  const identity = await reservationIdentity(tx, context, proposed, {
    operationId: input.operationId,
    sponsorRequestId: sponsor?.id ?? null,
    ...(authority.kind === "library" ? { management: authority.proof } : {}),
    epoch,
    mediaIds: proposedIds,
    movieAccess: options.movieAccess,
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
        epoch,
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
    epoch,
    newTargetIds,
  });
  if (generations === null)
    return declineRankedCandidate(
      rankedPack,
      "Candidate coverage cannot be claimed",
    );
  const choice = await reservationMovieChoice(
    tx,
    authority,
    options.movieAccess,
  );
  const attempt = await tx.acquisitionAttempt.create({
    data: {
      ...choice,
      releaseId,
      sponsorRequestId: sponsor?.id ?? null,
      mediaIds,
      generations,
      state: "reserved",
      operationId: input.operationId,
      coordinatorOperationId: input.operationId,
      recoveryEpoch: epoch,
      ...(identity === null
        ? {}
        : {
            identityEvidence: z.record(z.string(), z.json()).parse(identity),
          }),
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
  if (authority.kind === "library") authority.freshness.assertActive();
  return attempt.id;
}

function declineRankedCandidate(rankedPack: RankedPack, reason: string) {
  // Throw inside the transaction so both the selection and any new target
  // rows are rolled back before the coordinator considers another source.
  if (rankedPack !== undefined) throw new RankedCandidateUnavailable(reason);
  return null;
}

function reservationTargetCurrent(
  intent: {
    generation: number;
    automationEpoch: number;
    desiredPresence: boolean;
    monitoring: boolean;
    profileId: string | null;
  },
  expected: { generation: number; epoch: number; profileId: string },
) {
  return (
    intent.generation === expected.generation &&
    intent.automationEpoch === expected.epoch &&
    intent.desiredPresence &&
    intent.monitoring &&
    intent.profileId === expected.profileId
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
  const snapshot = await context.db.acquisitionReservation.findUnique({
    where: targetWhere(defaultScope(input.mediaId)),
    include: { attempt: true },
  });
  if (snapshot === null) return null;
  if (
    await replacesReservation(context.db, snapshot.attemptId, input.operationId)
  )
    return null;
  const recorded = ["imported", "submitting", "submission_unknown"].includes(
    snapshot.attempt.state,
  );
  const movieAccess = recorded
    ? undefined
    : await networkMovieAccess(context, snapshot.attempt.mediaIds);
  return serializable(context.db, async (tx) => {
    await lockAcquisitionMedia(tx, snapshot.attempt.mediaIds);
    await assertNoPublicationCompensationFence(tx, {
      mediaIds: snapshot.attempt.mediaIds,
    });
    await lockEffectiveRequests(tx, snapshot.attempt.mediaIds);
    const reservation = await tx.acquisitionReservation.findUnique({
      where: targetWhere(defaultScope(input.mediaId)),
      include: { attempt: { include: { release: true } } },
    });
    if (reservation === null) return null;
    if (
      reservation.attemptId !== snapshot.attemptId ||
      !(await recordsAuthorized(tx, {
        epoch: reservation.attempt.recoveryEpoch,
        mediaIds: reservation.attempt.mediaIds,
      }))
    )
      return {
        status: "blocked",
        attemptId: null,
        reason: "record_ownership_unconfirmed",
      };
    if (!(await lockRuntimeAuthority(tx, reservation.attempt.recoveryEpoch)))
      return {
        status: "blocked",
        attemptId: null,
        reason: "recovery_epoch_changed",
      };
    const waiting = {
      status: "waiting" as const,
      attemptId: null,
      reason: "existing_acquisition",
    };
    if (
      !["imported", "submitting", "submission_unknown"].includes(
        reservation.attempt.state,
      )
    )
      await assertAttemptMovieChoice(tx, reservation.attemptId, movieAccess);
    const identity = await assertAttemptIdentity(
      tx,
      reservation.attempt,
      {
        serverMachineId: context.serverMachineId,
        movieAccess,
        libraryManagement: context.libraryManagement,
      },
      "resume_recorded_submission",
    );
    const rawAttributes = {
      id: reservation.attempt.release.id,
      providerId: reservation.attempt.release.providerId,
      title: reservation.attempt.release.title,
      ...PublicReleaseAttributesSchema.parse(
        reservation.attempt.release.attributes,
      ),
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
    const generations = GenerationsSchema.parse(
      reservation.attempt.generations,
    );
    await tx.acquisitionReservation.update({
      where: targetWhere(defaultScope(input.mediaId)),
      data: { generation: input.generation },
    });
    await tx.acquisitionAttempt.update({
      where: { id: reservation.attemptId },
      data: {
        generations: { ...generations, [input.mediaId]: input.generation },
        failure: {
          ...z
            .record(z.string(), z.json())
            .parse(reservation.attempt.failure ?? {}),
          profileId: profile.id,
          profileVersion: profile.version,
        },
      },
    });
    const coordinatorId =
      reservation.attempt.coordinatorOperationId ??
      reservation.attempt.operationId;
    const coordinator = await tx.operation.findUniqueOrThrow({
      where: { id: coordinatorId },
    });
    if (
      coordinatorId !== input.operationId &&
      (coordinator.status === "queued" || coordinator.status === "running")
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
