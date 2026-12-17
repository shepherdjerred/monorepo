import type {
  AcquisitionAttempt,
  Prisma,
  ReleaseCandidate,
} from "#generated/prisma/client.ts";
import { MediaError } from "#application/errors.ts";
import { parseEpisodeCoordinates } from "#domain/acquisition-identity/parser.ts";
import { movieTitleWithoutCutMarkers } from "#domain/editions/release-v4.ts";
import {
  normalizeMediaTitle,
  parseReleaseName,
} from "#domain/release-parser.ts";
import { assertAutomaticIdentity } from "#infrastructure/acquisition-identity/automatic.ts";
import { sourceIdentityProof } from "#infrastructure/acquisition-identity/evaluation.ts";
import { identityHash } from "#infrastructure/acquisition-identity/snapshot.ts";
import { assertMovieCutV2 } from "#infrastructure/movie-editions/cut-v2.ts";
import {
  appendMovieAssessment,
  movieAssessmentCanonicalHash,
  movieAssessmentLookup,
  readMovieAssessment,
  type movieAssessmentContext,
} from "#infrastructure/movie-editions/release-assessment.ts";
import type { PublicationAuthorityReadBudget } from "#infrastructure/publication-proof/read-budget.ts";
import {
  MovieFilePlanSchema,
  type MovieAcquisitionIdentity,
  type MovieFilePlan,
} from "#shared/movie-editions/management/contracts.ts";
import type { MovieCutEvidenceV2 } from "#shared/movie-editions/cut-v2.ts";
import type { MovieReleaseAssessment } from "#shared/movie-editions/release-assessment.ts";

type Current = Awaited<ReturnType<typeof movieAssessmentContext>>;
type Recorded = {
  identity: MovieAcquisitionIdentity;
  release: ReleaseCandidate;
  assessment: MovieReleaseAssessment;
};

type Revalidation = {
  attempt: AcquisitionAttempt;
  recorded: Recorded;
  current: Current;
  budget?: PublicationAuthorityReadBudget | undefined;
  prepared?: MovieReleaseAssessment | undefined;
};

function changed(): never {
  throw new MediaError(
    "identity_mapping_changed",
    "The retained movie source cannot confirm this catalog revision",
    409,
  );
}

/** A title/year match alone cannot establish that the catalog still names the same TMDB work. */
function assertSameWork(
  attempt: AcquisitionAttempt,
  current: Current,
  recorded: Recorded,
) {
  const { media } = current;
  const { identity, release, assessment } = recorded;
  const coordinates = parseEpisodeCoordinates(release.title);
  const parsed = parseReleaseName(
    movieTitleWithoutCutMarkers(release.title, assessment.cut),
  );
  if (
    attempt.torrentId === null ||
    !["downloading", "validating", "imported", "completed"].includes(
      attempt.state,
    ) ||
    media.catalogState !== "ready" ||
    media.tmdbId === null ||
    media.year === null ||
    parsed.year !== media.year ||
    parsed.title !== normalizeMediaTitle(media.title) ||
    coordinates.invalid ||
    coordinates.forms.some((form) => form.kind !== "unknown") ||
    identity.proof.kind !== "automatic"
  )
    changed();
  const tmdb = String(media.tmdbId);
  const providerMatch = identity.proof.references.some(
    (ref) => ref.namespace === "tmdb" && ref.value === tmdb,
  );
  if (attempt.filePlan === null) {
    if (!providerMatch || attempt.state !== "downloading") changed();
    return null;
  }
  const plan = MovieFilePlanSchema.parse(attempt.filePlan);
  const entry = plan.entries[0];
  const ids = [...entry.libraryPath.matchAll(/\{tmdb-(\d+)\}/gu)];
  if (
    plan.attemptId !== attempt.id ||
    identityHash(plan.scope) !== identityHash(identity.scope) ||
    entry.identityEvidence.attemptIdentityHash !== identityHash(identity) ||
    ids.some((match) => match[1] !== tmdb) ||
    (!providerMatch && ids.length === 0)
  )
    changed();
  return entry;
}

type EditionEvidence = MovieFilePlan["entries"][0]["editionEvidence"];

/** The literal plan must match either the current parser result or its verified birth catalog. */
export function moviePlanCutsMatch(
  recorded: EditionEvidence,
  candidate: MovieCutEvidenceV2,
  member: MovieCutEvidenceV2 | undefined,
  birthCut: MovieCutEvidenceV2 | null,
) {
  if (member === undefined) return false;
  if (identityHash(recorded) === identityHash({ candidate, member }))
    return true;
  if (
    birthCut === null ||
    identityHash(recorded.candidate) !== identityHash(birthCut)
  )
    return false;
  const canonicalDigest = birthCut.canonicalDigest;
  return (
    identityHash(recorded) ===
    identityHash({
      candidate: { ...candidate, canonicalDigest },
      member: { ...member, canonicalDigest },
    })
  );
}

/** Reuse only an append-only interpretation of exactly the original release, parser and profile. */
async function reassessment(
  tx: Prisma.TransactionClient,
  { attempt, recorded, current, budget, prepared }: Revalidation,
) {
  if (prepared !== undefined) {
    // A completed receipt may reuse its established interpretation but can never mint a new one.
    if (attempt.state === "completed") changed();
    const appended = await appendMovieAssessment(tx, prepared, budget);
    return appended.value;
  }
  const row = await tx.movieReleaseAssessment.findUnique({
    where: {
      lookup: movieAssessmentLookup({
        ...recorded.assessment,
        canonicalHash: current.canonicalHash,
      }),
    },
  });
  if (row === null) changed();
  budget?.consume(1);
  return readMovieAssessment(row).value;
}

/** Caller holds the movie, target, request, runtime and release locks. Birth evidence stays literal. */
export async function assertRetainedMovieCatalog(
  tx: Prisma.TransactionClient,
  input: Revalidation,
) {
  const { recorded, current, attempt, budget } = input;
  const { assessment, identity, release } = recorded;
  const scope = identity.scope;
  if (
    movieAssessmentCanonicalHash(assessment.canonical, assessment) !==
    assessment.canonicalHash
  )
    throw new Error("Movie release assessment canonical hash is corrupt");
  if (
    current.runtimeMinutes !== assessment.runtimeMinutes ||
    current.originalLanguage !== assessment.originalLanguage ||
    identityHash(current.profile) !== identityHash(assessment.profile) ||
    identityHash(current.scope) !== identityHash(scope)
  )
    changed();
  const proof = sourceIdentityProof(current.media, release);
  if (
    identity.proof.kind !== "automatic" ||
    identityHash(proof) !==
      identityHash({
        basis: identity.proof.basis,
        references: identity.proof.references,
      })
  )
    changed();
  const refreshed = current.canonicalHash !== assessment.canonicalHash;
  const entry = refreshed ? assertSameWork(attempt, current, recorded) : null;
  const source = entry?.identityEvidence.sourceFile;
  const { candidate, members } = await assertMovieCutV2(tx, {
    scope,
    releaseId: release.id,
    predecessorAssetIds:
      entry?.previousAssetId == null ? [] : [entry.previousAssetId],
    ...(source === undefined
      ? { phase: "candidate" as const, members: [] as const }
      : {
          phase: "physical" as const,
          members: [{ attemptId: attempt.id, ...source }],
        }),
    budget,
  });
  // Preserve every parser input and result, including marker positions, provenance and issues.
  const expected = refreshed
    ? { ...assessment.cut, canonicalDigest: candidate.canonicalDigest }
    : assessment.cut;
  if (
    identityHash(candidate) !== identityHash(expected) ||
    (entry !== null &&
      !moviePlanCutsMatch(
        entry.editionEvidence,
        candidate,
        members[0],
        assessment.cut,
      ))
  )
    throw new MediaError(
      "movie_assessment_changed",
      "Movie acquisition cut evidence changed",
      409,
    );
  await assertAutomaticIdentity(
    tx,
    {
      ...release,
      attributes: assessment.attributes,
      mediaIds: [scope.mediaId],
    },
    current.canonical,
    candidate,
  );
  if (!refreshed) return false;
  const next = await reassessment(tx, input);
  // An existing assessment can predate a request-only version bump.
  if (
    identityHash(next) !==
    identityHash({
      ...assessment,
      canonical: {
        ...current.canonical,
        mediaVersion: next.canonical.mediaVersion,
      },
      canonicalHash: current.canonicalHash,
      cut: candidate,
    })
  )
    changed();
  return true;
}
