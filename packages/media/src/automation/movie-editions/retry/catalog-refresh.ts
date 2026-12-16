import type { MediaAutomationContext } from "#automation/context.ts";
import { prepareMovieAssessment } from "#automation/movie-editions/release-assessment.ts";
import { movieCanonicalIdentity } from "#infrastructure/acquisition-identity/snapshot.ts";
import {
  movieAssessmentCanonicalHash,
  movieAssessmentLookup,
} from "#infrastructure/movie-editions/release-assessment.ts";
import type { selectMovieRetryV4 } from "#infrastructure/movie-editions/lifecycle/retry/retry-selection.ts";
import type { PublicationAuthorityReadBudget } from "#infrastructure/publication-proof/read-budget.ts";

/** Decrypt and reparse outside locks. Only the locked retry admission can commit the assessment. */
export async function prepareMovieCatalogRefresh(
  context: MediaAutomationContext,
  source: Awaited<ReturnType<typeof selectMovieRetryV4>>["source"],
  budget: PublicationAuthorityReadBudget,
) {
  const { attempt, recorded } = source;
  if (
    attempt.torrent === null ||
    !["downloading", "validating", "imported"].includes(attempt.state)
  )
    return;
  const prior = recorded.assessment;
  const media = await context.db.mediaItem.findUniqueOrThrow({
    where: { id: prior.scope.mediaId },
  });
  const canonicalHash = movieAssessmentCanonicalHash(
    movieCanonicalIdentity(media),
    media,
  );
  if (
    canonicalHash === prior.canonicalHash ||
    prior.runtimeMinutes !== media.runtimeMinutes ||
    prior.originalLanguage !== media.originalLanguage
  )
    return;
  const previous = await context.db.movieReleaseAssessment.findUnique({
    where: { lookup: movieAssessmentLookup({ ...prior, canonicalHash }) },
    select: { id: true },
  });
  if (previous !== null) {
    budget.consume(1);
    return;
  }
  return prepareMovieAssessment(
    context,
    { releaseId: prior.releaseId, scope: prior.scope },
    budget,
  );
}
