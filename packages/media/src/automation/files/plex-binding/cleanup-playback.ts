import nodePath from "node:path";
import { workerFilePath } from "#automation/files/paths/locations.ts";
import { assertDefaultPhysicalAsset } from "#infrastructure/runtime/default-edition.ts";
import type { ContentReference } from "#automation/files/content-proof.ts";
import {
  FileGuardError,
  type FileContext,
  type Transaction,
} from "#automation/files/types.ts";
import { findPlexBindingsForMediaIds } from "#infrastructure/plex-binding/store.ts";
import type { PlexAccess } from "#shared/plex-events/contract.ts";
import { libraryLocation } from "#automation/files/removal-plan.ts";
import { identityHash } from "#infrastructure/acquisition-identity/snapshot.ts";

export type PlaybackSnapshot = {
  id: string;
  version: number;
  path: string;
  checksum: string;
  mediaIds: string[];
  access: PlexAccess;
};

/** Verify the version currently serving each title, even after several upgrades in one rollback window. */
export async function currentPlayback(
  context: FileContext,
  mediaIds: readonly string[],
): Promise<PlaybackSnapshot[]> {
  const coverage = await context.db.assetCoverage.findMany({
    where: {
      current: true,
      edition: "default",
      mediaId: { in: [...mediaIds] },
    },
    include: { asset: true, media: true },
  });
  if (mediaIds.some((id) => !coverage.some((item) => item.mediaId === id)))
    throw new FileGuardError("cleanup_playback_missing");
  const snapshots = new Map<string, PlaybackSnapshot>();
  for (const assetId of [
    ...new Set(coverage.map((item) => item.assetId)),
  ].sort()) {
    const asset = await context.db.libraryAsset.findUniqueOrThrow({
      where: { id: assetId },
      include: { coverage: { where: { current: true } } },
    });
    const coveredIds = asset.coverage.map((row) => row.mediaId).sort();
    const location = libraryLocation(context, asset.path);
    const access = await context.plexAccess(
      location.libraryKind === "movies" ? "movie" : "show",
    );
    const bindings = await findPlexBindingsForMediaIds(
      context.db,
      coveredIds,
      access.serverMachineId,
    );
    if (
      bindings.length !== coveredIds.length ||
      bindings.some(
        (binding) =>
          binding.assetId !== assetId ||
          binding.sectionKey !== access.sectionId,
      )
    )
      throw new FileGuardError("missing_binding");
    const available = await context.db.mediaItem.count({
      where: { id: { in: coveredIds }, availability: "available" },
    });
    if (
      !asset.owned ||
      asset.state !== "published" ||
      asset.checksum === null ||
      asset.plexPublishedAt === null ||
      available !== coveredIds.length
    )
      throw new FileGuardError("cleanup_playback_unverified");
    snapshots.set(asset.id, {
      id: asset.id,
      version: asset.version,
      path: asset.path,
      checksum: asset.checksum,
      mediaIds: coveredIds,
      access,
    });
  }
  return [...snapshots.values()];
}

export function playbackReferences(
  context: FileContext,
  libraryKind: "movies" | "tv",
  snapshots: readonly PlaybackSnapshot[],
): ContentReference[] {
  return snapshots.map((snapshot) => ({
    libraryKind,
    root: "library",
    path: nodePath.relative(
      context.roots[libraryKind].library,
      workerFilePath(context, snapshot.path),
    ),
  }));
}

export async function assertCurrentPlayback(
  tx: Transaction,
  context: FileContext,
  snapshots: readonly PlaybackSnapshot[],
): Promise<void> {
  if (context.contentProof === undefined)
    throw new Error("Cleanup requires content proofs");
  for (const snapshot of snapshots) {
    const bindings = await findPlexBindingsForMediaIds(
      tx,
      snapshot.mediaIds,
      snapshot.access.serverMachineId,
    );
    if (
      bindings.length !== snapshot.mediaIds.length ||
      bindings.some(
        (binding) =>
          binding.assetId !== snapshot.id ||
          binding.sectionKey !== snapshot.access.sectionId,
      )
    )
      throw new FileGuardError("binding_changed");
    await assertDefaultPhysicalAsset(tx, snapshot.id);
    const asset = await tx.libraryAsset.findUniqueOrThrow({
      where: { id: snapshot.id },
      include: {
        coverage: { where: { current: true }, include: { media: true } },
      },
    });
    if (
      !asset.owned ||
      asset.state !== "published" ||
      asset.version !== snapshot.version ||
      asset.path !== snapshot.path ||
      asset.checksum !== snapshot.checksum ||
      asset.plexPublishedAt === null ||
      identityHash(asset.coverage.map((item) => item.mediaId).sort()) !==
        identityHash([...snapshot.mediaIds].sort()) ||
      snapshot.mediaIds.some(
        (id) =>
          !asset.coverage.some(
            (item) =>
              item.mediaId === id && item.media.availability === "available",
          ),
      )
    )
      throw new FileGuardError("cleanup_playback_changed");
    if (
      (await context.contentProof.digest(
        workerFilePath(context, snapshot.path),
      )) !== snapshot.checksum
    )
      throw new FileGuardError("cleanup_playback_content_changed");
  }
}
