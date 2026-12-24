import { z } from "zod";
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

const DownloadedFileSchema = z.object({ releaseId: z.string() });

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
      select: { asset: { select: { upgradeLocked: true; properties: true } } };
    }) => PromiseLike<{
      asset: { upgradeLocked: boolean; properties: unknown };
    } | null>;
  };
};

/**
 * Returns true when an automatic upgrade must be skipped because either the
 * target intent or its current published asset is marked `upgradeLocked`, or
 * Media did not download the current file. An adopted file has no release to
 * compare against, and its owner never asked Media to replace it.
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
      select: { asset: { select: { upgradeLocked: true, properties: true } } },
    }),
  ]);
  if (currentCoverage === null) return false;
  const { asset } = currentCoverage;
  return (
    intent?.upgradeLocked === true ||
    asset.upgradeLocked ||
    !DownloadedFileSchema.safeParse(asset.properties).success
  );
}

export type IntentVariantScope = {
  kind: "movie" | "series";
  tmdbId: number;
  title: string;
  year: number | null;
  variant: string;
  normalizedVariant: string;
};

type MediaRootNode = {
  id: string;
  kind: string;
  title: string;
  year: number | null;
  tmdbId: number | null;
};

type MediaWithParents = MediaRootNode & {
  parent: (MediaRootNode & { parent: MediaRootNode | null }) | null;
};

function resolveRootMediaNode(media: MediaWithParents): MediaRootNode {
  if (media.kind === "movie") return media;
  if (media.parent?.kind === "series") return media.parent;
  return media.parent?.parent ?? media;
}

async function readEffectiveVariant(
  db: Database,
  mediaId: string,
  rootId: string,
): Promise<{ variant: string; normalizedVariant: string } | null> {
  const intent = await db.mediaIntent.findUnique({
    where: targetWhere(defaultScope(mediaId)),
    select: { variant: true },
  });
  const direct = normalizeVariant(intent?.variant);
  if (direct !== null && intent?.variant != null) {
    return { variant: intent.variant, normalizedVariant: direct };
  }
  if (rootId === mediaId) return null;
  const rootIntent = await db.mediaIntent.findUnique({
    where: targetWhere(defaultScope(rootId)),
    select: { variant: true },
  });
  const inherited = normalizeVariant(rootIntent?.variant);
  if (inherited === null || rootIntent?.variant == null) return null;
  return { variant: rootIntent.variant, normalizedVariant: inherited };
}

/**
 * Resolves the effective plaintext variant for a target media item (falling back
 * to its parent series intent for episodes). Returns null when no variant is set.
 */
export async function resolveIntentVariantScope(
  db: Database,
  mediaId: string,
): Promise<IntentVariantScope | null> {
  const media = await db.mediaItem.findUnique({
    where: { id: mediaId },
    select: {
      id: true,
      kind: true,
      title: true,
      year: true,
      tmdbId: true,
      parent: {
        select: {
          id: true,
          kind: true,
          title: true,
          year: true,
          tmdbId: true,
          parent: {
            select: {
              id: true,
              kind: true,
              title: true,
              year: true,
              tmdbId: true,
            },
          },
        },
      },
    },
  });
  if (media === null) return null;
  const root = resolveRootMediaNode(media);
  if (root.tmdbId === null) return null;
  const effective = await readEffectiveVariant(db, mediaId, root.id);
  if (effective === null) return null;
  return {
    kind: root.kind === "movie" ? "movie" : "series",
    tmdbId: root.tmdbId,
    title: root.title,
    year: root.year,
    ...effective,
  };
}

/** Marks a persisted ReleaseCandidate as rejected due to variant mismatch. */
export async function markCandidateVariantMismatch(
  db: Database,
  releaseId: string,
): Promise<void> {
  await db.releaseCandidate.update({
    where: { id: releaseId },
    data: {
      evaluation: {
        accepted: false,
        qualityRank: -1,
        score: 0,
        matchedFormats: [],
        reasons: ["variant_mismatch"],
      },
    },
  });
}

export const VARIANT_MISMATCH_EVALUATION = {
  accepted: false,
  qualityRank: -1,
  score: 0,
  matchedFormats: [],
  reasons: ["variant_mismatch"],
} as const;

/**
 * Evaluates a single provider candidate against a resolved intent variant scope.
 * Makes ZERO LLM calls when `scope` is null.
 */
export async function candidateMatchesIntentVariant(input: {
  db: Database;
  decisionClient: VariantDecisionClient | undefined;
  scope: IntentVariantScope | null;
  candidate: ProviderCandidate;
}): Promise<boolean> {
  if (input.scope === null) return true;
  const evaluation = await evaluateVariantCandidates({
    db: input.db,
    decisionClient: input.decisionClient ?? null,
    kind: input.scope.kind,
    tmdbId: input.scope.tmdbId,
    title: input.scope.title,
    year: input.scope.year,
    variant: input.scope.variant,
    candidates: [
      {
        candidateKey: `${input.candidate.providerId}:${input.candidate.providerReleaseId}`,
        title: input.candidate.title,
        providerId: input.candidate.providerId,
        sizeBytes: input.candidate.sizeBytes,
      },
    ],
  });
  return evaluation.decisions[0]?.matched ?? true;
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
  const scope = await resolveIntentVariantScope(input.db, input.mediaId);
  if (scope === null) return [...input.candidates];
  const evaluation = await evaluateVariantCandidates({
    db: input.db,
    decisionClient: input.decisionClient ?? null,
    kind: scope.kind,
    tmdbId: scope.tmdbId,
    title: scope.title,
    year: scope.year,
    variant: scope.variant,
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
