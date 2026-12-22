import type { MediaActor } from "#application/auth.ts";
import { requireOwner } from "#application/errors.ts";
import type { CredentialCipher } from "#application/security.ts";
import {
  ProviderIdSchema,
  type ProviderRegistry,
} from "#automation/providers.ts";
import {
  evaluateVariantCandidates,
  normalizeVariant,
  type VariantDecisionClient,
} from "#automation/variants/decisions.ts";
import {
  effectiveProviderPriority,
  providerDisplayName,
  sortProvidersByPriority,
} from "#domain/provider-tier.ts";
import type { ReleaseEvaluation } from "#domain/release-evaluation.ts";
import { candidateSourceEvidence } from "#infrastructure/acquisition-identity/source-evidence.ts";
import { IntegrationError } from "#integrations/http.ts";
import type { ProviderCandidate } from "#integrations/providers.ts";
import { PublicReleaseAttributesSchema } from "#shared/api.ts";
import type { ReleaseAttributes } from "#shared/contract.ts";
import {
  InteractiveSearchResponseSchema,
  type InteractiveSearchRequest,
  type InteractiveSearchResponse,
  type ProviderSearchError,
  type VariantMatch,
} from "#shared/interactive-search/contract.ts";
import {
  evaluateInteractiveCandidate,
  sortInteractiveResults,
  type EvaluatedInteractiveItem,
  type ResolvedSearchTarget,
} from "./evaluate-candidate.ts";
import { buildInteractiveSearchTarget } from "./target.ts";
import type { InteractiveTargetReader } from "./target-types.ts";

async function persistEvaluatedCandidate(
  db: InteractiveTargetReader,
  cipher: CredentialCipher | undefined,
  input: {
    source: ProviderCandidate;
    attributes: ReleaseAttributes;
    evaluation: ReleaseEvaluation;
    mediaId: string;
  },
): Promise<string> {
  if (cipher === undefined) return input.attributes.id;
  const aad = `release:${input.source.providerId}:${input.source.providerReleaseId}`;
  const encryptedSource = cipher.encrypt(JSON.stringify(input.source), aad);
  const row = await db.releaseCandidate.upsert({
    where: {
      providerId_providerReleaseId: {
        providerId: input.source.providerId,
        providerReleaseId: input.source.providerReleaseId,
      },
    },
    create: {
      id: input.attributes.id,
      providerId: input.source.providerId,
      providerReleaseId: input.source.providerReleaseId,
      title: input.source.title,
      mediaIds: [...input.attributes.mediaIds],
      searchedForMediaIds: [input.mediaId],
      sourceEvidence: candidateSourceEvidence(input.source),
      attributes: PublicReleaseAttributesSchema.parse(input.attributes),
      evaluation: input.evaluation,
      encryptedSource,
    },
    update: { evaluation: input.evaluation },
    select: { id: true },
  });
  return row.id;
}

function errorMessage(error: unknown): string {
  if (error instanceof IntegrationError) {
    return `${error.kind}${error.status === undefined ? "" : ` (HTTP ${String(error.status)})`}`;
  }
  return error instanceof Error ? error.message : "Provider search failed";
}

async function evaluateVariantMatches(
  deps: {
    db: InteractiveTargetReader;
    decisionClient?: VariantDecisionClient | null | undefined;
    now?: (() => Date) | undefined;
  },
  target: ResolvedSearchTarget,
  hits: readonly { source: ProviderCandidate }[],
): Promise<Map<string, VariantMatch>> {
  const result = new Map<string, VariantMatch>();
  const normalized = normalizeVariant(target.variant);
  if (normalized === null || target.rootTmdbId === null || hits.length === 0) {
    return result;
  }
  const evaluation = await evaluateVariantCandidates({
    db: deps.db,
    decisionClient: deps.decisionClient ?? null,
    kind: target.rootKind,
    tmdbId: target.rootTmdbId,
    title: target.rootTitle,
    year: target.rootYear,
    variant: target.variant,
    candidates: hits.map(({ source }) => ({
      candidateKey: `${source.providerId}:${source.providerReleaseId}`,
      title: source.title,
      providerId: source.providerId,
      sizeBytes: source.sizeBytes,
    })),
    ...(deps.now === undefined ? {} : { now: deps.now }),
  });
  for (const decision of evaluation.decisions) {
    if (!decision.evaluated) continue;
    result.set(decision.candidateKey, {
      matched: decision.matched,
      confidence: decision.confidence,
      cached: decision.cached,
    });
  }
  return result;
}

export async function runInteractiveReleaseSearch(
  deps: {
    db: InteractiveTargetReader;
    providers: ProviderRegistry;
    cipher?: CredentialCipher | undefined;
    decisionClient?: VariantDecisionClient | null | undefined;
    now?: (() => Date) | undefined;
  },
  actor: MediaActor,
  mediaId: string,
  input: InteractiveSearchRequest,
): Promise<InteractiveSearchResponse> {
  requireOwner(actor);
  const { target, profile } = await buildInteractiveSearchTarget(
    deps.db,
    mediaId,
    input,
  );
  const enabledProviders = sortProvidersByPriority(
    await deps.db.mediaProvider.findMany({
      where: { enabled: true, id: { in: ProviderIdSchema.options } },
      orderBy: { id: "asc" },
    }),
  );
  const providersQueried: string[] = [];
  const providerErrors: ProviderSearchError[] = [];
  const rawHits: { source: ProviderCandidate; priority: number }[] = [];
  for (const provider of enabledProviders) {
    const priority = effectiveProviderPriority(provider);
    providersQueried.push(provider.id);
    try {
      const hits = await deps.providers.withProvider(provider.id, (client) =>
        client.search({
          query: target.query,
          kind: target.searchKind,
          page: 1,
        }),
      );
      for (const source of hits) rawHits.push({ source, priority });
    } catch (error) {
      providerErrors.push({
        providerName: providerDisplayName(provider.id),
        message: errorMessage(error),
      });
    }
  }
  const variantMatches = await evaluateVariantMatches(deps, target, rawHits);
  const evaluated: EvaluatedInteractiveItem[] = [];
  for (const hit of rawHits) {
    const key = `${hit.source.providerId}:${hit.source.providerReleaseId}`;
    const item = await evaluateInteractiveCandidate({
      source: hit.source,
      target,
      profile,
      priority: hit.priority,
      variantMatch: variantMatches.get(key) ?? null,
    });
    const persistedId = await persistEvaluatedCandidate(deps.db, deps.cipher, {
      source: hit.source,
      attributes: item.attributes,
      evaluation: item.evaluation,
      mediaId: target.mediaId,
    });
    item.candidate.candidateId = persistedId;
    if (input.includeRejected || !item.candidate.rejected) {
      evaluated.push(item);
    }
  }
  return InteractiveSearchResponseSchema.parse({
    mediaId: target.mediaId,
    searchedAt: (deps.now ?? (() => new Date()))().toISOString(),
    providersQueried,
    providerErrors,
    results: sortInteractiveResults(evaluated),
  });
}
