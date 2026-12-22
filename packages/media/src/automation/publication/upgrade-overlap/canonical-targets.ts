import { z } from "zod";
import type { PlexBinding, Prisma } from "#generated/prisma/client.ts";
import { identityHash } from "#infrastructure/acquisition-identity/snapshot.ts";
import type { FilePlanEntrySchema } from "#shared/file-plan.ts";
import type { PlexAccess } from "#shared/plex-events/contract.ts";
import {
  plexScopeKey,
  type PlexBindingScope,
  type PlexCanonicalTarget,
} from "#automation/publication/association/types.ts";
import { findPlexBindingsForMediaIds } from "#infrastructure/plex-binding/store.ts";
import { PlexBindingProtection } from "#infrastructure/plex-binding/errors.ts";
import {
  CatalogReferenceSchema,
  type CatalogReference,
} from "#shared/acquisition/catalog.ts";
import { canonicalRootId } from "#infrastructure/editions/locks.ts";

function extractReferences(item: {
  kind: string;
  tmdbId: number | null;
  externalIds: Prisma.JsonValue;
}): CatalogReference[] {
  const kind = item.kind === "movie" ? "movie" : "series";
  const refs: CatalogReference[] = [];
  if (item.tmdbId !== null) {
    refs.push(
      CatalogReferenceSchema.parse({
        kind,
        namespace: "tmdb",
        value: String(item.tmdbId),
      }),
    );
  }
  const external = z
    .object({
      imdbId: z.string().optional(),
      imdb: z.string().optional(),
      tvdbId: z.union([z.string(), z.number()]).optional(),
      tvdb: z.union([z.string(), z.number()]).optional(),
    })
    .safeParse(item.externalIds);
  if (external.success) {
    const imdb = external.data.imdbId ?? external.data.imdb;
    if (imdb !== undefined) {
      const parsed = CatalogReferenceSchema.safeParse({
        kind,
        namespace: "imdb",
        value: imdb,
      });
      if (parsed.success) refs.push(parsed.data);
    }
    const tvdb = external.data.tvdbId ?? external.data.tvdb;
    if (tvdb !== undefined) {
      const parsed = CatalogReferenceSchema.safeParse({
        kind,
        namespace: "tvdb",
        value: String(tvdb),
      });
      if (parsed.success) refs.push(parsed.data);
    }
  }
  return refs;
}

export async function readCanonicalTargets(
  tx: Prisma.TransactionClient,
  scopes: readonly PlexBindingScope[],
  onInvalidScope: () => Error,
): Promise<PlexCanonicalTarget[]> {
  const items = await tx.mediaItem.findMany({
    where: { id: { in: scopes.map((scope) => scope.mediaId) } },
    include: { parent: { include: { parent: true } } },
  });
  const byId = new Map(items.map((item) => [item.id, item]));
  return scopes.map((scope) => {
    const item = byId.get(scope.mediaId);
    if (
      item === undefined ||
      (item.kind !== "movie" && item.kind !== "episode")
    )
      throw onInvalidScope();
    const root =
      item.kind === "movie"
        ? item
        : (item.parent?.parent ?? item.parent ?? item);
    const rootId = canonicalRootId(item);
    if (rootId === null) throw onInvalidScope();
    const references = extractReferences(root);
    if (item.kind === "movie") {
      return {
        kind: "movie",
        scope,
        canonicalRootId: rootId,
        references,
      };
    }
    if (item.seasonNumber === null || item.episodeNumber === null)
      throw new PlexBindingProtection("unresolved_numbering");
    return {
      kind: "episode",
      scope,
      canonicalRootId: rootId,
      references,
      coordinate: {
        mediaId: item.id,
        seriesId: rootId,
        seasonNumber: item.seasonNumber,
        episodeNumber: item.episodeNumber,
      },
    };
  });
}

type PlanEntry = z.infer<typeof FilePlanEntrySchema>;

export async function readPredecessorBindings(
  tx: Prisma.TransactionClient,
  entries: readonly PlanEntry[],
  access: PlexAccess,
): Promise<Map<string, PlexBinding>> {
  const mediaIds = entries.flatMap(({ previousAssetId, mediaIds: ids }) =>
    previousAssetId === null ? [] : ids,
  );
  const rows = await findPlexBindingsForMediaIds(
    tx,
    mediaIds,
    access.serverMachineId,
  );
  return new Map(rows.map((row) => [row.mediaId, row]));
}

export function currentPredecessor(input: {
  entry: PlanEntry;
  path: string | null;
  scopes: readonly PlexBindingScope[];
  epoch: number;
  access: PlexAccess;
  bindings: ReadonlyMap<string, PlexBinding>;
  onInvalidScope: () => Error;
  previousAsset:
    | {
        id: string;
        version: number;
        ownershipEpoch: number;
        checksum: string | null;
        path: string;
        sizeBytes: bigint;
        coverage: { mediaId: string; edition: string }[];
      }
    | undefined;
}) {
  const {
    entry,
    path: predecessorPath,
    scopes,
    epoch,
    access,
    bindings,
    onInvalidScope,
    previousAsset,
  } = input;
  if (predecessorPath === null || entry.previousAssetId === null) return null;
  if (
    previousAsset === undefined ||
    previousAsset.id !== entry.previousAssetId ||
    previousAsset.version !== entry.previousVersion ||
    previousAsset.ownershipEpoch !== epoch ||
    previousAsset.checksum !== entry.previousChecksum ||
    previousAsset.path !== predecessorPath ||
    identityHash(
      previousAsset.coverage.map((member) => plexScopeKey(member)).sort(),
    ) !== identityHash(scopes.map((member) => plexScopeKey(member)).sort())
  )
    throw onInvalidScope();
  const sizeBytes = previousAsset.sizeBytes.toString();
  const members = scopes.map((scope) => {
    const binding = bindings.get(scope.mediaId);
    if (
      binding === undefined ||
      binding.assetId !== previousAsset.id ||
      binding.sectionKey !== access.sectionId ||
      binding.filePath !== predecessorPath ||
      binding.partKey === null
    )
      throw new PlexBindingProtection("missing_binding");
    return {
      binding: {
        ratingKey: binding.ratingKey,
        partKey: binding.partKey,
        sectionKey: binding.sectionKey,
        filePath: binding.filePath,
      },
      predecessor: {
        ratingKey: binding.ratingKey,
        partId: binding.partKey,
      },
    };
  });
  return { members, file: { path: predecessorPath, sizeBytes } };
}
