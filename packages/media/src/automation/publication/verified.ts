import { z } from "zod";
import type { Prisma } from "#generated/prisma/client.ts";
import type { PlexItem } from "#integrations/plex.ts";
import type { publicationCoverageInclude } from "#automation/reconciliation/publication-evidence.ts";
import { PlexBindingProtection } from "#infrastructure/plex-binding/errors.ts";

const ExternalIdsSchema = z.record(z.string(), z.json());

export type VerifiedPublicationItem = {
  mediaId: string;
  assetId: string;
  ratingKey: string;
  partKey: string | null;
  filePath: string;
  externalIds: z.infer<typeof ExternalIdsSchema>;
};

function selectMatchingItem(
  coverage: Prisma.AssetCoverageGetPayload<{
    include: typeof publicationCoverageInclude;
  }>,
  candidates: readonly PlexItem[],
): PlexItem {
  if (candidates.length === 0)
    throw new PlexBindingProtection("metadata_changed");
  if (coverage.media.kind === "movie") {
    const movies = candidates.filter((item) => item.type === "movie");
    if (movies.length !== 1 || movies[0] === undefined)
      throw new PlexBindingProtection("ambiguous_item");
    const movie = movies[0];
    if (coverage.media.tmdbId !== null) {
      const tmdbGuids = (movie.Guid ?? []).filter((guid) =>
        guid.id.startsWith("tmdb://"),
      );
      if (
        tmdbGuids.length > 0 &&
        !tmdbGuids.some(
          (guid) => guid.id === `tmdb://${String(coverage.media.tmdbId)}`,
        )
      )
        throw new PlexBindingProtection("metadata_changed");
    }
    return movie;
  }
  const episodes = candidates.filter(
    (item) =>
      item.type === "episode" &&
      (coverage.media.seasonNumber === null ||
        item.parentIndex === undefined ||
        item.parentIndex === coverage.media.seasonNumber) &&
      (coverage.media.episodeNumber === null ||
        item.index === undefined ||
        item.index === coverage.media.episodeNumber),
  );
  if (episodes.length === 1 && episodes[0] !== undefined) return episodes[0];
  if (candidates.length === 1 && candidates[0] !== undefined)
    return candidates[0];
  throw new PlexBindingProtection("ambiguous_item");
}

function extractPartKey(item: PlexItem, filePath: string): string | null {
  for (const media of item.Media ?? []) {
    for (const part of media.Part) {
      if (part.file === filePath) return String(part.id);
    }
  }
  return null;
}

export function verifiedPublicationItems(input: {
  coverages: Prisma.AssetCoverageGetPayload<{
    include: typeof publicationCoverageInclude;
  }>[];
  items: Map<string, PlexItem[]>;
}): { verified: VerifiedPublicationItem[] } {
  if (
    new Set(input.coverages.map((coverage) => coverage.mediaId)).size !==
    input.coverages.length
  )
    throw new Error("Publication coverage repeats a canonical leaf");
  const verified: VerifiedPublicationItem[] = [];
  for (const coverage of input.coverages) {
    const candidates = input.items.get(coverage.asset.path) ?? [];
    const item = selectMatchingItem(coverage, candidates);
    verified.push({
      mediaId: coverage.mediaId,
      assetId: coverage.assetId,
      ratingKey: item.ratingKey,
      partKey: extractPartKey(item, coverage.asset.path),
      filePath: coverage.asset.path,
      externalIds: ExternalIdsSchema.parse(coverage.media.externalIds),
    });
  }
  return { verified };
}
