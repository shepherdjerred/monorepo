import { z } from "zod";

const source = z.enum(["radarr", "sonarr"]);
const scope = z.enum(["movie", "season"]);
const instance = z.hash("sha256");
const season = z.int().nonnegative();
const movie = z.string().regex(/^\d+$/u);
const series = z.string().regex(/^series:\d+$/u);
const episode = z.string().regex(/^episode:\d+$/u);
const root = z.union([movie, series]);
const external = z.int().positive();
const at = z.iso.datetime({ offset: true });
const request = z.strictObject({
  scope,
  active: z.boolean(),
  requestedAt: at.nullable(),
  tmdb: external,
  tvdb: external.nullable(),
  seasons: z.array(season),
});
const catalogRoot = z.strictObject({
  source,
  instance,
  id: root,
  tmdb: external.nullable(),
  tvdb: external.nullable(),
});
const event = z.strictObject({
  source,
  instance,
  root: root.nullable(),
  episode: episode.nullable(),
  at,
  sequence: z.int().positive(),
  quality: z.int().nonnegative().nullable(),
  action: z.enum(["grabbed", "downloadFailed", "downloadFolderImported"]),
});
const snapshot = z.strictObject({
  schemaVersion: z.literal(1),
  reviewed: z.int().positive(),
  requests: z.array(request),
  roots: z.array(catalogRoot),
  episodes: z.array(
    z.strictObject({
      instance,
      id: episode,
      parent: series,
      season,
      number: z.int().nonnegative(),
    }),
  ),
  events: z.array(event),
  searches: z.array(
    z.strictObject({
      scope,
      tmdb: external.nullable(),
      season: season.nullable(),
    }),
  ),
});

export type HistoryRequest = z.infer<typeof request>;
export type HistoryEvent = z.infer<typeof event>;
export type HistorySnapshot = z.infer<typeof snapshot>;

// A two-pass catalog from the same Radarr volume can bridge old captures
// predating the PVC identity convention. Never match a movie by local ID alone.
const movieCatalog = z.strictObject({
  instance,
  movies: z.array(z.strictObject({ id: movie, tmdb: external })).min(1),
});

export function historySnapshot(
  data: unknown,
  radarr?: unknown,
): HistorySnapshot {
  const parsed = snapshot.parse(data);
  if (parsed.requests.length !== parsed.reviewed)
    throw new Error("Reviewed Seerr capture is incomplete");
  if (radarr !== undefined) {
    const catalog = movieCatalog.parse(radarr);
    const bound = parsed.events.some(
      (row) => row.source === "radarr" && row.instance === catalog.instance,
    );
    if (!bound) throw new Error("Unbound Radarr catalog");
    const stored = parsed.roots.filter(
      (row) => row.source === "radarr" && row.instance === catalog.instance,
    );
    for (const row of catalog.movies) {
      const existing = stored.find((item) => item.id === row.id);
      if (existing === undefined) {
        parsed.roots.push({
          ...row,
          source: "radarr",
          instance: catalog.instance,
          tvdb: null,
        });
      } else if (existing.tmdb !== row.tmdb) {
        throw new Error("Conflicting Radarr catalog evidence");
      }
    }
  }
  const identities = [
    ...parsed.events.map((row) => [
      row.source,
      row.instance,
      "event",
      row.sequence,
    ]),
    ...parsed.roots.map((row) => [row.source, row.instance, "root", row.id]),
    ...parsed.episodes.map((row) => [
      "sonarr",
      row.instance,
      "episode",
      row.id,
    ]),
  ];
  if (
    new Set(identities.map((row) => JSON.stringify(row))).size !==
    identities.length
  )
    throw new Error("Duplicate source identity in history");
  return parsed;
}
