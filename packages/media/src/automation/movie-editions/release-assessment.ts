import {
  readRetainedProviderSource,
  retainedProviderSourceMatches,
} from "#automation/acquisition-management/retained-source.ts";
import { candidateSourceIdentity } from "#automation/candidate-evidence.ts";
import type { MediaAutomationContext } from "#automation/context.ts";
import { serializable } from "#automation/store.ts";
import type { ProviderCandidate } from "#integrations/providers.ts";
import { matchMovieReleaseV4 } from "#domain/editions/release-v4.ts";
import {
  candidateDigest,
  identityHash,
} from "#infrastructure/acquisition-identity/snapshot.ts";
import { canonicalReferences } from "#infrastructure/acquisition-identity/references.ts";
import { referenceConflict } from "#infrastructure/acquisition-identity/evaluation.ts";
import { cutCanonical } from "#infrastructure/editions/cut-context.ts";
import { lockMovieCommand } from "#infrastructure/movie-editions/locks.ts";
import {
  providerMovieCutV2,
  retainedMovieCutV2,
} from "#infrastructure/movie-editions/cut-v2.ts";
import {
  appendMovieAssessment,
  movieAssessmentContext,
} from "#infrastructure/movie-editions/release-assessment.ts";
import { PublicReleaseAttributesSchema } from "#shared/api.ts";
import { MovieReleaseAssessmentSchema } from "#shared/movie-editions/release-assessment.ts";
import type { MovieEditionScope } from "#shared/movie-editions/registry.ts";
import { collectResolvedEvidence } from "#migration/runtime-evidence.ts";
import {
  prepareResolvedMovieEvidenceV4,
  prepareResolvedMovieEvidenceV5,
} from "#migration/movie-evidence/prepare.ts";
import { isProgressiveQualityProfile } from "#domain/progressive-quality.ts";
import { MediaError } from "#application/errors.ts";
import type { PublicationAuthorityReadBudget } from "#infrastructure/publication-proof/read-budget.ts";

export function matchMovieCandidateAttributes(input: {
  id: string;
  media: Parameters<typeof referenceConflict>[0];
  source: Pick<
    ProviderCandidate,
    "providerId" | "title" | "sizeBytes" | "references"
  >;
  cut: Parameters<typeof matchMovieReleaseV4>[1];
}) {
  const catalog = canonicalReferences(input.media);
  const attributes = matchMovieReleaseV4(
    {
      id: input.id,
      providerId: input.source.providerId,
      title: input.source.title,
      sizeBytes: input.source.sizeBytes,
      media: {
        id: input.media.id,
        kind: "movie",
        title: input.media.title,
        year: input.media.year,
        aliases: catalog.aliases,
        externalIds: Object.fromEntries(
          catalog.references.map((ref) => [ref.namespace, ref.value]),
        ),
      },
      knownEpisodes: [],
      externalIds: Object.fromEntries(
        (input.source.references ?? []).map((ref) => [
          ref.namespace,
          ref.value,
        ]),
      ),
    },
    input.cut,
  ).attributes;
  if (referenceConflict(input.media, input.source.references ?? []))
    attributes.identityConfidence = "mismatch";
  return attributes;
}

export class ObservedMovieSourceChanged extends MediaError {
  constructor() {
    super(
      "identity_source_changed",
      "Observed provider source differs from its retained snapshot",
      409,
    );
  }
}

/** Reparse the actual retained source, never the old title interpretation or query's coverage. */
export async function prepareMovieAssessment(
  context: MediaAutomationContext,
  input: {
    releaseId: string;
    scope: MovieEditionScope;
    observedSource?: ProviderCandidate;
  },
  budget?: PublicationAuthorityReadBudget,
) {
  const current = await movieAssessmentContext(context.db, input.scope, budget);
  const release = await context.db.releaseCandidate.findUniqueOrThrow({
    where: { id: input.releaseId },
  });
  budget?.consume(1);
  if (release.encryptedSource === null || release.sourceEvidence === null)
    throw new MediaError(
      "identity_source_missing",
      "Movie assessment requires its retained provider source",
      409,
    );
  const source = readRetainedProviderSource(
    context.cipher,
    release.encryptedSource,
    release,
  );
  if (!retainedProviderSourceMatches(source, release))
    throw new MediaError(
      "identity_source_changed",
      "Encrypted provider source differs from its retained snapshot",
      409,
    );
  const cutIdentity = await cutCanonical(context.db, [input.scope.mediaId]);
  const cut = providerMovieCutV2(release.id, source, cutIdentity);
  if (
    identityHash(cut) !== identityHash(retainedMovieCutV2(release, cutIdentity))
  )
    throw new MediaError(
      "identity_source_changed",
      "Encrypted provider source differs from its retained public evidence",
      409,
    );
  if (
    input.observedSource !== undefined &&
    candidateSourceIdentity(source) !==
      candidateSourceIdentity(input.observedSource)
  )
    throw new ObservedMovieSourceChanged();
  const attributes = matchMovieCandidateAttributes({
    id: release.id,
    media: current.media,
    source,
    cut,
  });
  const progressive =
    current.rules.resolved !== undefined &&
    isProgressiveQualityProfile(current.rules);
  if (current.rules.resolved !== undefined) {
    const prepareEvidence = progressive
      ? prepareResolvedMovieEvidenceV5
      : prepareResolvedMovieEvidenceV4;
    attributes.resolvedEvidence = await collectResolvedEvidence(
      current.rules.resolved,
      prepareEvidence(
        current.rules.resolved,
        {
          id: release.id,
          title: source.title,
          identityConfirmed: attributes.identityConfidence === "exact",
          sizeBytes: source.sizeBytes,
          runtimeMinutes: current.runtimeMinutes,
          originalLanguage: current.originalLanguage,
          audioLanguages:
            attributes.audioLanguages.length === 0
              ? null
              : [...attributes.audioLanguages],
          specialEpisode: false,
        },
        cut,
      ),
    );
  }
  return MovieReleaseAssessmentSchema.parse({
    schemaVersion: 1,
    parserVersion: progressive ? "movie-release-v5" : "movie-release-v4",
    releaseId: release.id,
    scope: current.scope,
    sourceHash: candidateDigest(release),
    canonicalHash: current.canonicalHash,
    canonical: current.canonical,
    runtimeMinutes: current.runtimeMinutes,
    originalLanguage: current.originalLanguage,
    profile: current.profile,
    attributes: PublicReleaseAttributesSchema.parse(attributes),
    cut,
  });
}

export async function assessRetainedMovieRelease(
  context: MediaAutomationContext,
  input: Parameters<typeof prepareMovieAssessment>[1],
) {
  const value = await prepareMovieAssessment(context, input);
  return serializable(context.db, async (tx) => {
    await lockMovieCommand(tx, value.scope);
    return appendMovieAssessment(tx, value);
  });
}
