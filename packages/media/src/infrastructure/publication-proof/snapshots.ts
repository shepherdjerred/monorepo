import { subtitleSnapshotFields } from "#infrastructure/publication-proof/subtitle-fields.ts";
import type { Prisma, SubtitleAsset } from "#generated/prisma/client.ts";
import { videoSubtitleWhere } from "#automation/files/subtitle-lifecycle/ownership.ts";
import { PublicationAssetSnapshotSchema } from "#shared/publication-proof/intent.ts";
import { nativeJson } from "#shared/encoding/json.ts";
import { publicationAssetFields } from "./asset-fields.ts";

/** Same literal subtitle projection in both publication snapshot versions. */
export function publicationSubtitleSnapshot(row: SubtitleAsset) {
  return {
    ...subtitleSnapshotFields(row),
    provenance: nativeJson(row.provenance),
    matchingEvidence: nativeJson(row.matchingEvidence),
  };
}

export async function readPublicationSubtitleRows(
  tx: Prisma.TransactionClient,
  assetId: string,
) {
  const subtitles = await tx.subtitleAsset.findMany({
    where: { assetId },
    orderBy: { id: "asc" },
  });
  const physical = await tx.subtitleAsset.findMany({
    where: {
      assetId,
      state: { in: ["installed", "superseded"] },
      AND: [videoSubtitleWhere],
    },
    select: { id: true },
    orderBy: { id: "asc" },
  });
  return { subtitles, physical };
}

/** Exact DB counterpart of a physical observation; never supplies filesystem identity. */
export async function snapshotPublicationAsset(
  tx: Prisma.TransactionClient,
  assetId: string,
) {
  const asset = await tx.libraryAsset.findUniqueOrThrow({
    where: { id: assetId },
    include: {
      coverage: {
        orderBy: { mediaId: "asc" },
      },
    },
  });
  const { subtitles, physical } = await readPublicationSubtitleRows(
    tx,
    assetId,
  );
  const physicalIds = new Set(physical.map((row) => row.id));
  const snapshots = subtitles.map((row) => publicationSubtitleSnapshot(row));
  return PublicationAssetSnapshotSchema.parse({
    ...publicationAssetFields(asset),
    coverage: asset.coverage.map(({ mediaId, edition, current }) => ({
      mediaId,
      edition,
      current,
    })),
    subtitles: snapshots.filter((row) => physicalIds.has(row.id)),
    subtitleHistory: snapshots.filter((row) => !physicalIds.has(row.id)),
  });
}
