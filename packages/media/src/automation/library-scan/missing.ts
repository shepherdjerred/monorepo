import type { Database } from "#infrastructure/database.ts";
import type { Prisma } from "#generated/prisma/client.ts";
import { lockCanonicalMedia } from "#infrastructure/editions/locks.ts";
import { closeAssetSubtitleOperations } from "#automation/subtitles/claims.ts";
import { syncRootMediaAddedAt } from "#infrastructure/library/views/library-added.ts";
import type { LibraryScanSummary } from "#shared/system/contract.ts";

/** More losses than this in one scan look like a storage fault, not cleanup. */
const MAX_MISSING_SHARE = 0.2;
const ALWAYS_ALLOWED_MISSING = 25;

export type MissingFilesInput = {
  /** Every file the scan listed. */
  listed: ReadonlySet<string>;
  roots: readonly string[];
  /** Files recorded after the listing began were never looked for. */
  startedAt: Date;
};

type Result = Pick<LibraryScanSummary, "removedFiles" | "errors">;

/**
 * Records files deleted outside Media. Their titles stop being wanted, so a
 * deletion is never answered with a new download. A library folder that lost
 * most of its files changes nothing and is reported.
 */
export async function settleMissingFiles(
  db: Database,
  input: MissingFilesInput,
): Promise<Result> {
  const result: Result = { removedFiles: 0, errors: [] };
  for (const root of input.roots) {
    const known = await db.libraryAsset.findMany({
      where: {
        owned: true,
        state: "published",
        path: { startsWith: `${root}/` },
        createdAt: { lt: input.startedAt },
      },
      select: { id: true, path: true, version: true },
      orderBy: { id: "asc" },
    });
    const missing = known.filter((asset) => !input.listed.has(asset.path));
    if (implausible(known.length, missing.length)) {
      result.errors.push({
        relativePath: root,
        message: `${String(missing.length)} of ${String(known.length)} known files are missing, so none were changed. Check that the library is mounted.`,
      });
      continue;
    }
    for (const asset of missing)
      if (await db.$transaction((tx) => retireMissingFile(tx, asset)))
        result.removedFiles++;
  }
  return result;
}

function implausible(known: number, missing: number): boolean {
  if (missing === 0) return false;
  if (missing === known) return true;
  return missing > Math.max(ALWAYS_ALLOWED_MISSING, known * MAX_MISSING_SHARE);
}

async function retireMissingFile(
  tx: Prisma.TransactionClient,
  asset: { id: string; version: number },
): Promise<boolean> {
  const coverage = await tx.assetCoverage.findMany({
    where: { assetId: asset.id },
    select: { mediaId: true, current: true },
  });
  const mediaIds = coverage.map((row) => row.mediaId);
  await lockCanonicalMedia(tx, mediaIds);
  // An acquisition in progress owns its files; the next scan looks again.
  const reserved = await tx.acquisitionReservation.count({
    where: { mediaId: { in: mediaIds } },
  });
  if (reserved > 0) return false;
  const retired = await tx.libraryAsset.updateMany({
    where: { id: asset.id, version: asset.version, state: "published" },
    data: { state: "removed", version: { increment: 1 } },
  });
  if (retired.count === 0) return false;
  await closeAssetSubtitleOperations(tx, asset.id, "asset_missing");
  const currentIds: string[] = [];
  for (const row of coverage)
    if (row.current) {
      await replaceCurrentFile(tx, asset.id, row.mediaId);
      currentIds.push(row.mediaId);
    }
  if (currentIds.length > 0) await syncRootMediaAddedAt(tx, currentIds);
  return true;
}

async function replaceCurrentFile(
  tx: Prisma.TransactionClient,
  assetId: string,
  mediaId: string,
): Promise<void> {
  await tx.assetCoverage.update({
    where: { assetId_mediaId: { assetId, mediaId } },
    data: { current: false },
  });
  const other = await tx.assetCoverage.findFirst({
    where: {
      mediaId,
      edition: "default",
      asset: { state: "published", owned: true },
    },
    orderBy: { asset: { createdAt: "desc" } },
    select: { assetId: true },
  });
  if (other !== null) {
    await tx.assetCoverage.update({
      where: { assetId_mediaId: { assetId: other.assetId, mediaId } },
      data: { current: true },
    });
    return;
  }
  await tx.mediaItem.update({
    where: { id: mediaId },
    data: { availability: "removed", version: { increment: 1 } },
  });
  await tx.mediaIntent.updateMany({
    where: { mediaId, edition: "default" },
    data: {
      availability: "removed",
      desiredPresence: false,
      monitoring: false,
      libraryMonitoring: false,
      intentionallyRemovedAt: new Date(),
      generation: { increment: 1 },
      version: { increment: 1 },
    },
  });
  await tx.applicationEvent.create({
    data: {
      mediaId,
      kind: "library_file_missing",
      payload: { assetId },
    },
  });
}
