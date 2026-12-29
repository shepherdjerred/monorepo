import { chooseUpgrade, evaluateRelease } from "#domain/quality.ts";
import { playbackProperties } from "#infrastructure/quality-guide/legacy-probe.ts";
import { acceptedFallbackReasons } from "#domain/release-evaluation.ts";
import {
  PublicReleaseAttributesSchema,
  QualityRulesSchema,
} from "#shared/api.ts";
import type { ReleaseAttributes } from "#shared/contract.ts";
import {
  FileGuardError,
  type Transaction,
  type FilePlanEntry,
} from "#automation/files/types.ts";
import { Prisma } from "#generated/prisma/client.ts";
import { z } from "zod";
import { defaultScope } from "#shared/editions/scope.ts";
import { targetWhere } from "#infrastructure/editions/targets.ts";
import {
  currentMeasuredQuality,
  currentDefaultCoverageQuery,
} from "#automation/acquisition-management/current-quality.ts";
import {
  manualOverrideFor,
  parseSelectionPayload,
} from "#automation/acquisition-management/selection-payload.ts";
import { measuredQualityError } from "#automation/files/content-rejection.ts";
import { isProgressiveQualityProfile } from "#domain/progressive-quality.ts";

const StoredReleaseSchema = PublicReleaseAttributesSchema.extend({
  id: z.string(),
  providerId: z.string(),
  title: z.string(),
});
const DownloadedFileSchema = z.object({ releaseId: z.string() });

/** Preserve intent lookup → shared profile lock → current profile lookup order. */
export async function loadLockedDefaultProfile(
  tx: Transaction,
  mediaId: string,
) {
  const intent = await tx.mediaIntent.findUniqueOrThrow({
    where: targetWhere(defaultScope(mediaId)),
  });
  if (intent.profileId === null) throw new FileGuardError("profile_missing");
  await tx.$queryRaw(
    Prisma.sql`SELECT id FROM "QualityProfile" WHERE id = ${intent.profileId} FOR SHARE`,
  );
  const profile = await tx.qualityProfile.findUniqueOrThrow({
    where: { id: intent.profileId },
  });
  return { intent, profile };
}

/** Live generations may advance through owner Retry while the immutable plan retains its birth. */
export async function assertProfile(
  tx: Transaction,
  entry: FilePlanEntry,
  generations: Readonly<Record<string, number>> = entry.generations,
): Promise<void> {
  const properties = z
    .object({ profileVersions: z.record(z.string(), z.number().int()) })
    .parse(entry.properties);
  for (const mediaId of entry.mediaIds) {
    const { intent, profile } = await loadLockedDefaultProfile(tx, mediaId);
    if (
      profile.version !== properties.profileVersions[mediaId] ||
      intent.generation !== generations[mediaId]
    )
      throw new FileGuardError("profile_obsolete");
  }
}

type MeasuredUpgradeReader = Parameters<typeof playbackProperties>[0] & {
  mediaIntent: {
    findUniqueOrThrow: (args: {
      where: ReturnType<typeof targetWhere>;
      include: { profile: true };
    }) => PromiseLike<{
      profile: { id: string; version: number; rules: unknown } | null;
    }>;
  };
  assetCoverage: {
    findMany: (
      args: ReturnType<typeof currentDefaultCoverageQuery>,
    ) => PromiseLike<
      {
        assetId: string;
        asset: Parameters<typeof playbackProperties>[1] & {
          coverage: {
            media: Parameters<typeof currentMeasuredQuality>[1][number];
          }[];
        };
      }[]
    >;
  };
  acquisitionReservation?: {
    findUnique: (args: {
      where: ReturnType<typeof targetWhere>;
      select: {
        attempt: {
          select: {
            releaseId: true;
            operationId: true;
            coordinatorOperationId: true;
          };
        };
      };
    }) => PromiseLike<{
      attempt: {
        releaseId: string;
        operationId: string;
        coordinatorOperationId: string | null;
      };
    } | null>;
  };
  operation?: {
    findMany: (args: {
      where: { id: { in: string[] } };
      select: { kind: true; payload: true };
    }) => PromiseLike<{ kind: string; payload: unknown }[]>;
  };
};

async function isManualReplacement(
  db: Pick<MeasuredUpgradeReader, "acquisitionReservation" | "operation">,
  mediaId: string,
  releaseId: string,
): Promise<boolean> {
  if (db.acquisitionReservation === undefined || db.operation === undefined)
    return false;
  const reservation = await db.acquisitionReservation.findUnique({
    where: targetWhere(defaultScope(mediaId)),
    select: {
      attempt: {
        select: {
          releaseId: true,
          operationId: true,
          coordinatorOperationId: true,
        },
      },
    },
  });
  if (reservation === null || reservation.attempt.releaseId !== releaseId)
    return false;
  const operationIds = [
    reservation.attempt.operationId,
    ...(reservation.attempt.coordinatorOperationId !== null &&
    reservation.attempt.coordinatorOperationId !==
      reservation.attempt.operationId
      ? [reservation.attempt.coordinatorOperationId]
      : []),
  ];
  const operations = await db.operation.findMany({
    where: { id: { in: operationIds } },
    select: { kind: true, payload: true },
  });
  return operations.some(
    (operation) =>
      manualOverrideFor(
        operation.kind,
        parseSelectionPayload(operation.payload),
      ).selectedReleaseId === releaseId,
  );
}

type CurrentCoverageRow = Awaited<
  ReturnType<MeasuredUpgradeReader["assetCoverage"]["findMany"]>
>[number];

async function assertMeasuredPredecessor(
  db: MeasuredUpgradeReader,
  current: CurrentCoverageRow,
  context: {
    measured: ReleaseAttributes;
    profile: Parameters<typeof chooseUpgrade>[0]["profile"];
    mediaId: string;
  },
): Promise<void> {
  const properties = await playbackProperties(db, current.asset);
  const parsed = StoredReleaseSchema.safeParse(properties);
  if (!parsed.success) {
    if (
      !DownloadedFileSchema.safeParse(properties).success &&
      (await isManualReplacement(db, context.mediaId, context.measured.id))
    )
      return;
    throw parsed.error;
  }
  const previous = currentMeasuredQuality(
    parsed.data,
    current.asset.coverage.map((item) => item.media),
  );
  const decision = chooseUpgrade({
    candidate: context.measured,
    current: previous,
    profile: context.profile,
    mediaIds: [context.mediaId],
  });
  if (!decision.upgrade)
    throw new FileGuardError(`measured_upgrade_rejected:${decision.reason}`);
}

export async function assertMeasuredUpgrade(
  db: MeasuredUpgradeReader,
  measured: ReleaseAttributes,
  mediaIds: readonly string[],
  publishedAssetId?: string,
) {
  const profileVersions: Record<string, number> = {};
  const qualityFallbackReasons: string[] = [];
  let progressive = mediaIds.length > 0;
  for (const mediaId of mediaIds) {
    const intent = await db.mediaIntent.findUniqueOrThrow({
      where: targetWhere(defaultScope(mediaId)),
      include: { profile: true },
    });
    if (intent.profile === null) throw new FileGuardError("profile_missing");
    const profile = {
      ...QualityRulesSchema.parse(intent.profile.rules),
      id: intent.profile.id,
      version: intent.profile.version,
    };
    progressive &&= isProgressiveQualityProfile(profile);
    const evaluated = evaluateRelease(measured, profile, [mediaId]);
    if (!evaluated.accepted)
      throw measuredQualityError(measured, profile, mediaId, evaluated);
    qualityFallbackReasons.push(...acceptedFallbackReasons(evaluated));
    const coverage = await db.assetCoverage.findMany(
      currentDefaultCoverageQuery(mediaId),
    );
    for (const current of coverage) {
      if (current.assetId === publishedAssetId) continue;
      await assertMeasuredPredecessor(db, current, {
        measured,
        profile,
        mediaId,
      });
    }
    profileVersions[mediaId] = profile.version;
  }
  return {
    profileVersions,
    qualityFallbackReasons: [...new Set(qualityFallbackReasons)].sort(),
    ...(progressive ? { progressive: true as const } : {}),
  };
}

export function storedMeasuredRelease(value: unknown): ReleaseAttributes {
  return StoredReleaseSchema.parse(value);
}
