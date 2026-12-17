import { z } from "zod";
import { CandidateSourceEvidenceSchema } from "#shared/acquisition/identity.ts";
import type {
  AcquisitionAttempt,
  AcquisitionReservation,
  Prisma,
} from "#generated/prisma/client.ts";
import type { MediaAutomationContext } from "#automation/context.ts";
import { serializable } from "#automation/store.ts";
import { assertNoExternalLibrary } from "#infrastructure/external-library/protection.ts";
import { networkMovieAccess } from "#automation/editions/access.ts";
import { requireMovieChoiceAccess } from "#infrastructure/movie-editions/access.ts";
import { lockMovieCommand } from "#infrastructure/movie-editions/locks.ts";
import {
  captureMovieChoiceV4,
  assertMovieChoiceV4,
} from "#infrastructure/movie-editions/lifecycle/authority.ts";
import { movieAcquisitionIdentityV4 } from "#infrastructure/movie-editions/lifecycle/identity.ts";
import { assertMovieAcquisitionOperationV4 } from "#infrastructure/movie-editions/lifecycle/operation.ts";
import { assertCurrentMovieAssessment } from "#infrastructure/movie-editions/release-assessment.ts";
import { assertNoPublicationCompensationFence } from "#infrastructure/native-compensation/fence.ts";
import { lockRuntimeAuthority } from "#infrastructure/handoff/authority.ts";
import { identityHash } from "#infrastructure/acquisition-identity/snapshot.ts";
import {
  MovieOperationV4Schema,
  type MovieOperationV4,
} from "#shared/movie-editions/lifecycle/automation-v4.ts";
import type { MovieReleaseAssessmentRef } from "#shared/movie-editions/release-assessment.ts";
import { reserveMovieProviderUpgradeAllowed } from "#automation/acquisition-management/provider-admission.ts";
import { isProgressiveQualityProfile } from "#domain/progressive-quality.ts";
import { currentMovieReleaseV4 } from "./candidates.ts";
import { requireMovieAcquisitionAuthorityV4 } from "./acquisition-authority.ts";
import { movieManagementContext } from "./management-context.ts";
import {
  linkReplacement,
  releaseStalledReservation,
  replacesReservation,
} from "#automation/transfer-recovery/reservation.ts";
import {
  MovieAcquisitionIdentitySchema,
  type MovieBirthAuthoritySchema,
} from "#shared/movie-editions/management/contracts.ts";
import type { MovieManagementInvocation } from "#infrastructure/movie-editions/management/invocation.ts";
import type { MovieChoiceAccess } from "#infrastructure/movie-editions/access.ts";

type SelectedMovie = {
  releaseId: string;
  assessment: MovieReleaseAssessmentRef;
};
export const movieCandidateIneligible = Symbol("movie-candidate-ineligible");

async function movieSourceMissing(
  tx: Prisma.TransactionClient,
  sourceEvidence: unknown,
) {
  // A new provider listing may share a hash with a lost transfer. Reusing it
  // would strand the new reservation behind the same retained ownership row.
  const { infoHash } = CandidateSourceEvidenceSchema.parse(sourceEvidence);
  return (
    (await tx.torrent.count({ where: { infoHash, state: "missing" } })) !== 0
  );
}

function choicePointer(proof: z.infer<typeof MovieBirthAuthoritySchema>) {
  return proof.schemaVersion === 1
    ? {
        movieEditionChoiceId: proof.choiceId,
        movieEditionChoiceRevision: proof.choiceRevision,
      }
    : { movieEditionChoiceId: null, movieEditionChoiceRevision: null };
}

export async function reserveMovieCandidateV4(
  initial: MediaAutomationContext,
  raw: MovieOperationV4,
  selected: SelectedMovie,
  epoch: number,
) {
  const attempt = await tryReserveMovieCandidateV4(
    initial,
    raw,
    selected,
    epoch,
  );
  return attempt === movieCandidateIneligible ? null : attempt;
}

/** Reserve one edition under the same canonical/request/runtime locks used by its command. */
export async function tryReserveMovieCandidateV4(
  initial: MediaAutomationContext,
  raw: MovieOperationV4,
  selected: SelectedMovie,
  epoch: number,
) {
  const context = movieManagementContext(initial);
  const input = MovieOperationV4Schema.parse(raw);
  const access = requireMovieChoiceAccess(
    (await networkMovieAccess(context, [input.mediaId])) ?? {},
  );
  if (!(await context.gates.acquisition())) return null;
  return serializable(context.db, async (tx) => {
    const target = await lockEligibleMovieTarget(tx, input, epoch);
    if (target === null) return null;
    const existing = await tx.acquisitionReservation.findUnique({
      where: {
        mediaId_edition: {
          mediaId: input.mediaId,
          edition: input.scope.edition,
        },
      },
      include: { attempt: true },
    });
    if (
      existing !== null &&
      !(await replacesReservation(tx, existing.attemptId, input.operationId))
    )
      return reuseMovieReservation(tx, {
        existing,
        input,
        selected,
        epoch,
        access,
        invocation: context.movieManagement,
      });
    const assessed = await assertCurrentMovieAssessment(
      tx,
      selected.assessment,
      input.scope,
      selected.releaseId,
    );
    if (await movieSourceMissing(tx, assessed.release.sourceEvidence))
      return movieCandidateIneligible;
    const candidate = {
      id: selected.releaseId,
      providerId: assessed.release.providerId,
      title: assessed.release.title,
      ...assessed.value.attributes,
    };
    const profile = {
      id: assessed.current.profile.id,
      version: assessed.current.profile.version,
      ...assessed.current.rules,
    };
    if (
      !(await reserveMovieProviderUpgradeAllowed(
        context,
        {
          candidate,
          current: await currentMovieReleaseV4(tx, input.scope),
          profile,
          mediaIds: [input.mediaId],
          mediaId: input.mediaId,
          releaseId: selected.releaseId,
          edition: input.scope.edition,
        },
        tx,
      ))
    )
      return isProgressiveQualityProfile(profile)
        ? movieCandidateIneligible
        : null;
    const authority = await requireMovieAcquisitionAuthorityV4(
      tx,
      input.scope,
      access,
      context.movieManagement,
    );
    const sponsorRequestId =
      authority.kind === "request" ? authority.sponsor.request.id : null;
    const birth =
      authority.kind === "library"
        ? authority
        : await captureMovieChoiceV4(tx, {
            scope: input.scope,
            sponsorRequestId: authority.sponsor.request.id,
            epoch,
            access,
          });
    const identity = await movieAcquisitionIdentityV4(tx, {
      operationId: input.operationId,
      sponsorRequestId,
      ...(authority.kind === "library" ? { management: authority.proof } : {}),
      releaseId: selected.releaseId,
      epoch,
      scope: input.scope,
      assessment: selected.assessment,
      access,
    });
    if (
      existing !== null &&
      !(await releaseStalledReservation(tx, existing.attempt, {
        operationId: input.operationId,
        mediaIds: [input.mediaId],
        epoch,
        sourceEvidence: assessed.release.sourceEvidence,
        now: context.now?.().getTime() ?? Date.now(),
      }))
    )
      return movieCandidateIneligible;
    const attempt = await tx.acquisitionAttempt.create({
      data: {
        edition: input.scope.edition,
        releaseId: selected.releaseId,
        sponsorRequestId,
        mediaIds: [input.mediaId],
        generations: { [input.mediaId]: target.generation },
        operationId: input.operationId,
        coordinatorOperationId: input.operationId,
        recoveryEpoch: epoch,
        state: "reserved",
        ...choicePointer(birth.proof),
        movieEditionAuthority: birth.proof,
        identityEvidence: z.record(z.string(), z.json()).parse(identity),
        failure: { profileId: profile.id, profileVersion: profile.version },
        reservations: {
          create: {
            mediaId: input.mediaId,
            generation: target.generation,
          },
        },
      },
    });
    await linkReplacement(tx, existing, attempt.id);
    await tx.operation.update({
      where: { id: input.operationId },
      data: { status: "running" },
    });
    await tx.mediaIntent.update({
      where: {
        mediaId_edition: {
          mediaId: input.mediaId,
          edition: input.scope.edition,
        },
      },
      data: { availability: "searching" },
    });
    await tx.mediaItem.update({
      where: { id: input.mediaId },
      data: {
        version: { increment: 1 },
        ...(input.scope.edition === "default"
          ? { availability: "searching" }
          : {}),
      },
    });
    authority.freshness.assertActive();
    birth.freshness.assertActive();
    return attempt.id;
  });
}

async function lockEligibleMovieTarget(
  tx: Prisma.TransactionClient,
  input: MovieOperationV4,
  epoch: number,
) {
  const { target } = await lockMovieCommand(tx, input.scope);
  await assertNoExternalLibrary(tx, [input.mediaId], input.scope.edition);
  await assertNoPublicationCompensationFence(tx, { mediaIds: [input.mediaId] });
  if (!(await lockRuntimeAuthority(tx, epoch))) return null;
  const operation = await assertMovieAcquisitionOperationV4(
    tx,
    input.operationId,
    input.scope,
    epoch,
  );
  if (
    ["completed", "failed"].includes(operation.operation.status) ||
    operation.input.generation !== input.generation ||
    target?.generation !== input.generation ||
    target.automationEpoch !== epoch ||
    !target.monitoring ||
    !target.desiredPresence ||
    target.intentionallyRemovedAt !== null
  )
    return null;
  const removing = await tx.retentionDecision.count({
    where: {
      mediaId: input.mediaId,
      edition: input.scope.edition,
      state: { in: ["warning_pending", "grace_period", "quarantined"] },
    },
  });
  return removing === 0 ? target : null;
}

async function reuseMovieReservation(
  tx: Prisma.TransactionClient,
  state: {
    existing: AcquisitionReservation & { attempt: AcquisitionAttempt };
    input: MovieOperationV4;
    selected: SelectedMovie;
    epoch: number;
    access: MovieChoiceAccess;
    invocation: MovieManagementInvocation;
  },
) {
  const { existing, input, selected, epoch, access, invocation } = state;
  if (
    existing.attempt.operationId !== input.operationId ||
    existing.attempt.releaseId !== selected.releaseId
  )
    return null;
  const identity = MovieAcquisitionIdentitySchema.parse(
    existing.attempt.identityEvidence,
  );
  if (identityHash(identity.assessment) !== identityHash(selected.assessment))
    return null;
  await assertCurrentMovieAssessment(
    tx,
    identity.assessment,
    input.scope,
    selected.releaseId,
  );
  const guard = await assertMovieChoiceV4(tx, {
    attemptId: existing.attemptId,
    scope: input.scope,
    epoch,
    access,
    invocation,
  });
  guard.assertActive();
  return existing.attemptId;
}
