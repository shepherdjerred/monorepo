import { subtitleSnapshotFields } from "#infrastructure/publication-proof/subtitle-fields.ts";
import type { Prisma, SubtitleAsset } from "#generated/prisma/client.ts";
import {
  NativeQuarantineSubtitleSchema,
  type NativeQuarantineFile,
} from "#shared/native-recovery/quarantine.ts";
import { snapshotActiveSubtitles } from "#automation/native-archive/subtitles.ts";
import { snapshotHash } from "#migration/profile-import.ts";

function snapshot(row: SubtitleAsset) {
  return NativeQuarantineSubtitleSchema.parse({
    ...subtitleSnapshotFields(row),
  });
}

/** Only exact committed quarantine participants; independent receipt-owned archives stay separate. */
export async function snapshotQuarantinedSubtitles(
  tx: Prisma.TransactionClient,
  assetId: string,
): Promise<NativeQuarantineFile["subtitles"]> {
  return await snapshotActiveSubtitles(tx, assetId, snapshot, "Quarantine");
}

/** Pure binding validation also used before any filesystem inspection. */
export function assertQuarantinedSubtitleBindings(
  file: NativeQuarantineFile,
): void {
  for (const subtitle of file.subtitles) {
    if (
      subtitle.assetId !== file.assetId ||
      subtitle.ownershipEpoch !== file.ownershipEpoch ||
      subtitle.videoChecksum !== file.checksum ||
      subtitle.videoVersion !== file.assetVersion
    )
      throw new Error(
        "Quarantined subtitle belongs to a different video version or ownership epoch",
      );
    const sidecar = file.sidecars.find(
      (item) => item.subtitleId === subtitle.id,
    );
    if (subtitle.storageKind === "sidecar") {
      if (
        sidecar?.checksum !== subtitle.checksum ||
        subtitle.path !== `/data/${file.libraryKind}/${sidecar.libraryPath}` ||
        subtitle.streamIndex !== null
      )
        throw new Error(
          "Quarantined sidecar manifest does not match stored participant",
        );
    } else if (
      sidecar !== undefined ||
      subtitle.path !== null ||
      subtitle.streamIndex === null ||
      subtitle.codec === null
    )
      throw new Error(
        "Quarantined embedded subtitle has contradictory storage identity",
      );
  }
  if (
    file.sidecars.length !==
    file.subtitles.filter((item) => item.storageKind === "sidecar").length
  )
    throw new Error("Quarantined sidecar manifest coverage is incomplete");
}

/** Physical rebaseline changes neither quality/provenance nor quarantine state. */
export async function rebindQuarantinedSubtitles(
  tx: Prisma.TransactionClient,
  file: NativeQuarantineFile,
  epoch: number,
  newAssetVersion: number,
) {
  assertQuarantinedSubtitleBindings(file);
  if (epoch <= file.ownershipEpoch || newAssetVersion !== file.assetVersion + 1)
    throw new Error(
      "Quarantined subtitle renewal requires a later restore epoch",
    );
  if (
    snapshotHash(await snapshotQuarantinedSubtitles(tx, file.assetId)) !==
    snapshotHash(file.subtitles)
  )
    throw new Error("Quarantined subtitle snapshot changed");
  const asset = await tx.libraryAsset.findUniqueOrThrow({
    where: { id: file.assetId },
  });
  if (
    !asset.owned ||
    asset.state !== "quarantined" ||
    asset.version !== newAssetVersion ||
    asset.ownershipEpoch !== epoch ||
    asset.checksum !== file.checksum ||
    asset.path !== file.canonicalPath
  )
    throw new Error(
      "Quarantined video authority was not rebound in this transaction",
    );
  const bindings = [];
  for (const subtitle of file.subtitles) {
    const updated = await tx.subtitleAsset.updateMany({
      where: {
        id: subtitle.id,
        version: subtitle.version,
        state: "quarantined",
        ownershipEpoch: subtitle.ownershipEpoch,
        videoVersion: subtitle.videoVersion,
      },
      data: {
        ownershipEpoch: epoch,
        version: { increment: 1 },
        videoVersion: newAssetVersion,
      },
    });
    if (updated.count !== 1)
      throw new Error(
        "Quarantined subtitle participant changed during renewal",
      );
    bindings.push({
      id: subtitle.id,
      version: subtitle.version + 1,
      videoVersion: newAssetVersion,
      checksum: subtitle.checksum,
      storageKind: subtitle.storageKind,
    });
  }
  return bindings;
}
