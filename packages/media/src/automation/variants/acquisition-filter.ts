import type { Database } from "#infrastructure/database.ts";
import { IntegrationError } from "#integrations/http.ts";
import type { ProviderCandidate } from "#integrations/providers.ts";
import type { ProviderRegistry } from "#automation/providers.ts";
import { defaultScope } from "#shared/editions/scope.ts";
import { targetWhere } from "#infrastructure/editions/targets.ts";
import {
  evaluateVariantCandidates,
  normalizeVariant,
  type VariantDecisionClient,
} from "./decisions.ts";

export type UpgradeLockReader = {
  mediaIntent: {
    findUnique: (args: {
      where: ReturnType<typeof targetWhere>;
      select: { upgradeLocked: true };
    }) => PromiseLike<{ upgradeLocked: boolean } | null>;
  };
  assetCoverage: {
    findFirst: (args: {
      where: { mediaId: string; edition: "default"; current: true };
      select: { asset: { select: { upgradeLocked: true } } };
    }) => PromiseLike<{ asset: { upgradeLocked: boolean } } | null>;
  };
};

/**
 * Returns true when an automatic upgrade must be skipped because either the
 * target intent or its current published asset is marked `upgradeLocked`.
 */
export async function isUpgradeLocked(
  db: UpgradeLockReader,
  mediaId: string,
): Promise<boolean> {
  const [intent, currentCoverage] = await Promise.all([
    db.mediaIntent.findUnique({
      where: targetWhere(defaultScope(mediaId)),
      select: { upgradeLocked: true },
    }),
    db.assetCoverage.findFirst({
      where: { mediaId, edition: "default", current: true },
      select: { asset: { select: { upgradeLocked: true } } },
    }),
  ]);
  if (currentCoverage === null) return false;
  return intent?.upgradeLocked === true || currentCoverage.asset.upgradeLocked;
}

/**
 * Resolves the target intent's variant and filters tracker candidates through
 * `evaluateVariantCandidates`. Makes ZERO LLM calls when no variant is set.
 */
export async function filterCandidatesByIntentVariant(input: {
  db: Database;
  decisionClient: VariantDecisionClient | undefined;
  mediaId: string;
  candidates: readonly ProviderCandidate[];
}): Promise<ProviderCandidate[]> {
  if (input.candidates.length === 0) return [];
  const intent = await input.db.mediaIntent.findUnique({
    where: targetWhere(defaultScope(input.mediaId)),
    select: {
      variant: true,
      media: {
        select: {
          kind: true,
          title: true,
          year: true,
          tmdbId: true,
          parent: {
            select: {
              kind: true,
              title: true,
              year: true,
              tmdbId: true,
              parent: {
                select: {
                  kind: true,
                  title: true,
                  year: true,
                  tmdbId: true,
                },
              },
            },
          },
        },
      },
    },
  });
  const variant = normalizeVariant(intent?.variant);
  if (
    intent === null ||
    variant === null ||
    input.decisionClient === undefined
  ) {
    return [...input.candidates];
  }
  const root =
    intent.media.kind === "movie"
      ? intent.media
      : intent.media.parent?.kind === "series"
        ? intent.media.parent
        : (intent.media.parent?.parent ?? intent.media);
  if (root.tmdbId === null) return [...input.candidates];
  const evaluation = await evaluateVariantCandidates({
    db: input.db,
    decisionClient: input.decisionClient,
    kind: root.kind === "movie" ? "movie" : "series",
    tmdbId: root.tmdbId,
    title: root.title,
    year: root.year,
    variant: intent.variant,
    candidates: input.candidates.map((candidate) => ({
      candidateKey: `${candidate.providerId}:${candidate.providerReleaseId}`,
      title: candidate.title,
      providerId: candidate.providerId,
      sizeBytes: candidate.sizeBytes,
    })),
  });
  const byKey = new Map(
    evaluation.decisions.map((decision) => [decision.candidateKey, decision]),
  );
  return input.candidates.filter((candidate) => {
    const decision = byKey.get(
      `${candidate.providerId}:${candidate.providerReleaseId}`,
    );
    return decision === undefined || decision.matched;
  });
}

/** Searches enabled providers, excludes held hashes, and applies variant matching in one batch. */
export async function searchAndFilterProviderCandidates(input: {
  db: Database;
  providers: ProviderRegistry;
  decisionClient: VariantDecisionClient | undefined;
  providerIds: readonly string[];
  mediaId: string;
  query: string;
  kind: "movie" | "tv";
  held: ReadonlySet<string>;
}): Promise<ProviderCandidate[]> {
  const gathered: ProviderCandidate[] = [];
  for (const providerId of input.providerIds) {
    try {
      const candidates = await input.providers.withProvider(
        providerId,
        (client) =>
          client.search({
            query: input.query,
            kind: input.kind,
            page: 1,
          }),
      );
      gathered.push(
        ...candidates.filter(
          (candidate) => !input.held.has(candidate.infoHash.toLowerCase()),
        ),
      );
    } catch (error) {
      if (!(error instanceof IntegrationError)) throw error;
    }
  }
  return filterCandidatesByIntentVariant({
    db: input.db,
    decisionClient: input.decisionClient,
    mediaId: input.mediaId,
    candidates: gathered,
  });
}
