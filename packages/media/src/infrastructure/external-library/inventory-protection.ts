import path from "node:path";
import { z } from "zod";
import { Prisma } from "#generated/prisma/client.ts";
import { analyzeCutTexts } from "#domain/editions/parse.ts";
import { conventionalMovieCutTexts } from "#domain/editions/parse-v2.ts";
import { canonicalReferences } from "#infrastructure/acquisition-identity/references.ts";
import { identityHash } from "#infrastructure/acquisition-identity/snapshot.ts";
import { movieCutMatches } from "#shared/movie-editions/cut-v2.ts";
import type { MovieEditionKey } from "#shared/movie-editions/registry.ts";
import { matchesReferences } from "#shared/plex-binding/canonical.ts";
import { EXTERNAL_INVENTORY_FRESHNESS_MS } from "./availability.ts";

const Candidate = z.object({
  id: z.uuid(),
  kind: z.enum(["movie", "episode"]),
  tmdbId: z.int().positive(),
  title: z.string(),
  externalIds: z.json(),
  path: z.string(),
  guids: z.json(),
});
const Guids = z.array(z.object({ id: z.string() }));

function sameLeaf(row: z.infer<typeof Candidate>, edition: MovieEditionKey) {
  const parsed = Guids.safeParse(row.guids);
  const root = row.kind === "movie" ? "/data/movies/" : "/data/tv/";
  if (
    !parsed.success ||
    !row.path.startsWith(root) ||
    path.posix.normalize(row.path) !== row.path ||
    row.path.split("/").includes(".media-control") ||
    /[\0\r\n\\]/u.test(row.path)
  )
    return false;
  const guids = parsed.data.map(({ id }) => id);
  if (
    !matchesReferences(guids, [
      { namespace: "tmdb", value: String(row.tmdbId) },
    ])
  )
    return false;
  if (row.kind === "episode") return edition === "default";
  const { references, aliases } = canonicalReferences(row);
  if (!matchesReferences(guids, references)) return false;
  const identity = { rootMediaId: row.id, title: row.title, aliases };
  const cut = conventionalMovieCutTexts(
    analyzeCutTexts({
      canonical: { ...identity, digest: identityHash(identity) },
      attribution: "torrent_member",
      texts: [
        {
          text: row.path.slice(root.length),
          provenance: { kind: "release-title", field: "plexPartPath" },
        },
      ],
    }),
  );
  return cut.issues.length === 0 && movieCutMatches(edition, cut.conclusion);
}

/**
 * A fresh, exact Plex observation can veto a duplicate, never establish
 * availability or ownership. The source collection is complete at section 2.
 * Match only the requested leaves, even for a pack. Keep the scan and its
 * observations in one snapshot because the scanner updates rows in place.
 */
export async function unregisteredInventoryMatch(
  tx: Prisma.TransactionClient,
  mediaIds: readonly string[],
  edition: MovieEditionKey,
) {
  const now = new Date();
  const since = new Date(now.getTime() - EXTERNAL_INVENTORY_FRESHNESS_MS);
  const rows = await tx.$queryRaw(Prisma.sql`
    WITH latest AS (
      SELECT id, "startedAt", "completedAt" FROM "ReconciliationScan"
      WHERE kind = 'inventory' AND progress->'section' IN ('2'::jsonb, '3'::jsonb, '4'::jsonb)
      ORDER BY "startedAt" DESC, id DESC LIMIT 1
    )
    SELECT m.id, m.kind::text, m."tmdbId", m.title, m."externalIds", p.path, p.guids
    FROM latest s JOIN "PlexInventoryObservation" p ON p."scanId" = s.id
    JOIN "MediaItem" m ON p.kind = m.kind::text
      AND p.guids @> jsonb_build_array(jsonb_build_object('id', 'tmdb://' || m."tmdbId"))
    WHERE m.id IN (${Prisma.join([...mediaIds])})
      AND m."catalogState" = 'ready' AND m."tmdbId" IS NOT NULL
      AND p."observedAt" BETWEEN ${since} AND ${now}
      AND p."observedAt" >= s."startedAt"
      AND (s."completedAt" IS NULL OR p."observedAt" <= s."completedAt")
      AND p."sectionId" = COALESCE(m."externalIds"->>'plexSectionId', p."sectionId")
      AND ((p.kind = 'movie' AND p."seasonNumber" IS NULL AND p."episodeNumber" IS NULL)
        OR (p.kind = 'episode' AND p."seasonNumber" = m."seasonNumber"
          AND p."episodeNumber" = m."episodeNumber"))
      AND NOT EXISTS (
        SELECT FROM "AssetCoverage" c WHERE c."mediaId" = m.id AND c.current
          AND c.edition = ${edition}
      )
      AND NOT EXISTS (SELECT FROM "LibraryAsset" a WHERE a.path = p.path AND a.owned)
      -- An in-flight or subsequently rolled back Media publication can have
      -- appeared in Plex before it acquired a durable LibraryAsset row.
      AND NOT EXISTS (
        SELECT FROM "AcquisitionAttempt" a
        WHERE a.edition = ${edition} AND m.id = ANY(a."mediaIds")
          AND p."observedAt" >= a."createdAt"
          AND (a.state IN ('validating','imported') OR p."observedAt" <= a."updatedAt")
          AND COALESCE(a."filePlan"->'entries', a."filePlan") @> jsonb_build_array(
            jsonb_build_object('mediaIds', jsonb_build_array(m.id),
              'libraryPath', regexp_replace(p.path, '^/data/(movies|tv)/', ''))
          )
      )
  `);
  return z
    .array(Candidate)
    .parse(rows)
    .some((row) => sameLeaf(row, edition));
}
