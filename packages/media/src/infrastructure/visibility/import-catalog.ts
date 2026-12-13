import { z } from "zod";
import type {
  AcquisitionAttempt,
  Operation,
  Prisma,
} from "#generated/prisma/client.ts";
import { recordedAcquisitionIdentity } from "#shared/acquisition/recorded-identity.ts";
import { MovieOperationV4Schema } from "#shared/movie-editions/lifecycle/automation-v4.ts";
import {
  identityHash,
  movieCanonicalIdentity,
} from "#infrastructure/acquisition-identity/snapshot.ts";
import {
  movieAssessmentCanonicalHash,
  readMovieAssessment,
} from "#infrastructure/movie-editions/release-assessment.ts";

export type HeldMovieImport = {
  key: string;
  reservation: {
    mediaId: string;
    edition: string;
    generation: number;
    target: { automationEpoch: number };
    attempt: Pick<
      AcquisitionAttempt,
      "mediaIds" | "releaseId" | "identityEvidence"
    >;
  };
  operation: Pick<Operation, "id" | "kind" | "payload">;
};

const Coordinator = z.object({
  ...MovieOperationV4Schema.shape,
  kind: z.string(),
  recoveryEpoch: z.int().nonnegative(),
});

function retainedImport({ key, reservation, operation }: HeldMovieImport) {
  const { mediaId, edition, generation, target, attempt } = reservation;
  const identity = recordedAcquisitionIdentity(attempt.identityEvidence);
  if (
    identity === null ||
    (identity.schemaVersion !== 2 && identity.schemaVersion !== 3) ||
    (operation.kind !== "reconcile_movie_edition_v4" &&
      operation.kind !== "acquire_movie_edition_v4") ||
    attempt.mediaIds.length !== 1 ||
    attempt.mediaIds[0] !== mediaId ||
    identity.scope.mediaId !== mediaId ||
    identity.scope.edition !== edition ||
    identity.birthEpoch !== target.automationEpoch ||
    identity.source.releaseId !== attempt.releaseId
  )
    return [];
  const command = Coordinator.parse(operation.payload);
  if (
    command.operationId !== operation.id ||
    command.kind !== operation.kind ||
    command.mediaId !== mediaId ||
    command.generation !== generation ||
    command.recoveryEpoch !== target.automationEpoch ||
    command.scope.mediaId !== mediaId ||
    command.scope.edition !== edition
  )
    return [];
  return [{ key, identity }];
}

/** Only the held attempts' immutable assessment IDs participate, never title history. */
export async function readChangedMovieCatalogs(
  tx: Prisma.TransactionClient,
  held: HeldMovieImport[],
) {
  const retained = held.flatMap((candidate) => retainedImport(candidate));
  if (retained.length === 0) return [];
  const ids = [
    ...new Set(retained.map(({ identity }) => identity.assessment.id)),
  ];
  const assessments = await tx.movieReleaseAssessment.findMany({
    where: { id: { in: ids } },
    take: ids.length,
    include: {
      target: {
        select: {
          media: {
            select: {
              id: true,
              kind: true,
              version: true,
              tmdbId: true,
              title: true,
              year: true,
              externalIds: true,
              runtimeMinutes: true,
              originalLanguage: true,
            },
          },
        },
      },
    },
  });
  const byId = new Map(assessments.map((row) => [row.id, row]));
  return retained.flatMap(({ key, identity }) => {
    const row = byId.get(identity.assessment.id);
    if (row === undefined) return [];
    const { value, ref } = readMovieAssessment(row);
    const { media } = row.target;
    if (
      media.kind !== "movie" ||
      media.id !== identity.scope.mediaId ||
      value.scope.edition !== identity.scope.edition ||
      ref.hash !== identity.assessment.hash ||
      value.releaseId !== identity.source.releaseId ||
      value.sourceHash !== identity.source.candidateDigest ||
      identityHash(value.canonical) !== identityHash(identity.canonical)
    )
      return [];
    if (
      movieAssessmentCanonicalHash(value.canonical, value) !==
      value.canonicalHash
    )
      throw new Error("Movie release assessment canonical hash is corrupt");
    const current = movieAssessmentCanonicalHash(
      movieCanonicalIdentity(media),
      media,
    );
    return current === value.canonicalHash ? [] : [key];
  });
}
