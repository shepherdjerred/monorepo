import type { PlexItem } from "#integrations/plex.ts";
import type { PlexAccess } from "#shared/plex-events/contract.ts";
import type { PlexCanonicalTarget } from "./types.ts";

/** Synthetic canonical targets and Plex items for replacement-parts unit tests. */
export function associationFixture(
  kind: "movie" | "episode" = "movie",
  count = 1,
) {
  const rootId = crypto.randomUUID();
  const scopes = Array.from({ length: count }, () => ({
    mediaId: kind === "movie" ? rootId : crypto.randomUUID(),
    edition: "default" as const,
  })).sort((a, b) => a.mediaId.localeCompare(b.mediaId));
  const canonicalTargets: PlexCanonicalTarget[] = scopes.map((scope, index) =>
    kind === "movie"
      ? {
          kind: "movie",
          scope,
          canonicalRootId: rootId,
          references: [{ kind: "movie", namespace: "tmdb", value: "123" }],
        }
      : {
          kind: "episode",
          scope,
          canonicalRootId: rootId,
          references: [{ kind: "series", namespace: "tmdb", value: "123" }],
          coordinate: {
            mediaId: scope.mediaId,
            seriesId: rootId,
            seasonNumber: 1,
            episodeNumber: index + 1,
          },
        },
  );
  const canonicalPath = `/data/${kind === "movie" ? "movies" : "tv"}/Synthetic.mkv`;
  const access: PlexAccess = {
    serverMachineId: "synthetic-server",
    sectionId: "1",
    sectionType: kind === "movie" ? "movie" : "show",
  };
  const items: PlexItem[] = scopes.map((_scope, index) => ({
    ratingKey: String(index + 10),
    type: kind,
    title: "Synthetic",
    Guid: [{ id: `tmdb://${kind === "movie" ? "123" : String(index + 1000)}` }],
    Media: [{ Part: [{ id: 500, file: canonicalPath, size: 128 }] }],
    ...(kind === "movie"
      ? {}
      : {
          parentRatingKey: "900",
          grandparentRatingKey: "901",
          parentIndex: 1,
          index: index + 1,
        }),
  }));
  return {
    canonicalPath,
    access,
    canonicalTargets,
    items,
  };
}
