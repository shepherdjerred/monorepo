import { z } from "zod";
import { FileOperationConflict } from "#filesystem/operations-types.ts";
import { safePath } from "#filesystem/operations-io.ts";
import { ContentProof } from "#filesystem/content-proof.ts";
import { inspectMedia, MediaToolError } from "#filesystem/media-tools.ts";
import { lockAcquisitionMedia } from "#infrastructure/acquisition-identity/locks.ts";
import {
  lockRuntimeAuthority,
  runtimeAuthority,
  recordsAuthorized,
} from "#infrastructure/runtime/authority.ts";
import {
  LEGACY_PROBE_KIND,
  LegacyProbeSchema,
  legacyProbeKey,
} from "#infrastructure/quality-guide/legacy-probe.ts";
import {
  FileGuardError,
  type FileContext,
  type Transaction,
} from "#automation/files/types.ts";
import { libraryLocation } from "#automation/files/removal-plan.ts";
import { probeAttributes } from "#automation/files/inspection.ts";
import type { MediaFileActivities } from "#shared/automation.ts";

/** One owned, published native file per activity. Skip evidence already bound
 * to this version so an interrupted sweep resumes without rehashing the library. */
export async function measureLegacyPlaybackV1(
  context: FileContext,
  { afterAssetId }: { afterAssetId: string | null },
): ReturnType<MediaFileActivities["measureLegacyPlaybackV1"]> {
  const runtime = await runtimeAuthority(context.db);
  if (!runtime.active || !(await context.enabled.acquisition()))
    return { status: "protected", nextAssetId: null };
  const rows = await context.db.$queryRaw`
    SELECT a."id" FROM "LibraryAsset" a
    WHERE a."id" > ${afterAssetId ?? ""} AND a."owned"
      AND a."ownershipEpoch" = ${runtime.epoch} AND a."edition" = 'default'
      AND a."state" = 'published' AND a."plexPublishedAt" IS NOT NULL
      AND a."checksum" IS NOT NULL AND a."properties" ? 'quality'
      AND NOT (a."properties" ? 'videoCompatibility')
      AND EXISTS (SELECT 1 FROM "AssetCoverage" c
        JOIN "MediaIntent" i ON i."mediaId" = c."mediaId" AND i."edition" = c."edition"
        JOIN "QualityProfile" p ON p."id" = i."profileId"
        WHERE c."assetId" = a."id" AND c."current"
          AND p."rules" #>> '{managedGuide,preset}' = 'living-room-v1')
      AND NOT EXISTS (SELECT 1 FROM "ApplicationEvent" e
        WHERE e."dedupeKey" = concat_ws(':', ${LEGACY_PROBE_KIND}::text, a."id", a."version", a."ownershipEpoch", a."checksum"))
    ORDER BY a."id" LIMIT 1`;
  const id = z.array(z.object({ id: z.string() })).parse(rows)[0]?.id;
  if (id === undefined) return { status: "empty", nextAssetId: null };
  try {
    const measured = await measure(context, id, runtime.epoch);
    return { status: measured ? "measured" : "protected", nextAssetId: id };
  } catch (error) {
    const unreadable =
      error instanceof MediaToolError && error.reason === "failed";
    if (
      unreadable ||
      error instanceof FileGuardError ||
      error instanceof FileOperationConflict
    )
      return { status: "protected", nextAssetId: id };
    throw error;
  }
}

function readCurrent(tx: Transaction, id: string, epoch: number) {
  return tx.libraryAsset.findFirst({
    where: {
      id,
      state: "published",
      edition: "default",
      owned: true,
      ownershipEpoch: epoch,
      plexPublishedAt: { not: null },
    },
    include: {
      coverage: {
        where: { current: true },
        select: { mediaId: true },
        orderBy: { mediaId: "asc" },
        take: 101,
      },
    },
  });
}

async function measure(context: FileContext, id: string, epoch: number) {
  const asset = await readCurrent(context.db, id, epoch);
  if (
    asset?.checksum == null ||
    asset.coverage.length === 0 ||
    asset.coverage.length > 100
  )
    return false;
  const mediaIds = asset.coverage.map((item) => item.mediaId);
  const scope = { epoch, mediaIds, assetIds: [id] };
  if (!(await recordsAuthorized(context.db, scope))) return false;
  const { libraryKind, libraryPath } = libraryLocation(context, asset.path);
  const roots = context.roots[libraryKind];
  await context.verifyStorageAuthority(roots);
  const path = await safePath(roots.library, libraryPath, false);
  const proof = new ContentProof();
  await proof.capture(path, () =>
    context.checkpoint("legacy-playback-hashing"),
  );
  const { file } = await proof.reviewCaptured(path);
  if (
    file?.sha256 !== asset.checksum ||
    file.sizeBytes !== String(asset.sizeBytes)
  )
    return false;
  await context.checkpoint("legacy-playback-probe");
  const probe = await (context.inspect ?? inspectMedia)(path);
  if (probe.format.size !== file.sizeBytes) return false;
  const { quality } = z.object({ quality: z.string() }).parse(asset.properties);
  const payload = LegacyProbeSchema.parse({
    schemaVersion: 1,
    assetId: id,
    version: asset.version,
    epoch,
    checksum: asset.checksum,
    measured: {
      ...probeAttributes(probe, quality),
      runtimeMs: Math.round(Number(probe.format.duration) * 1000),
    },
  });
  await context.checkpoint("legacy-playback-verified");
  await context.verifyStorageAuthority(roots);
  if (!(await context.enabled.acquisition())) return false;
  return context.db.$transaction(async (tx) => {
    await lockAcquisitionMedia(tx, mediaIds);
    if (
      !(await lockRuntimeAuthority(tx, epoch)) ||
      !(await recordsAuthorized(tx, scope))
    )
      return false;
    const current = await readCurrent(tx, id, epoch);
    if (
      current?.version !== asset.version ||
      current.checksum !== asset.checksum ||
      current.path !== asset.path ||
      current.sizeBytes !== asset.sizeBytes ||
      current.coverage.length !== mediaIds.length ||
      current.coverage.some((item, index) => item.mediaId !== mediaIds[index])
    )
      return false;
    await proof.reviewCaptured(path);
    const dedupeKey = legacyProbeKey(asset);
    await tx.applicationEvent.upsert({
      where: { dedupeKey },
      update: {},
      create: { kind: LEGACY_PROBE_KIND, dedupeKey, payload },
    });
    return true;
  });
}
