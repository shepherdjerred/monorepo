import { z } from "zod";
import type { Prisma } from "#generated/prisma/client.ts";
import { MigrationRecordSchema, SourceKindSchema } from "#shared/migration.ts";
import { RecoveryClaimProjectionSchema } from "#shared/recovery-claims.ts";
import { catalogIdentity } from "#migration/catalog-targets.ts";
import { snapshotHash } from "#migration/profile-import.ts";
import { recordKey } from "#migration/capture/capture-validation.ts";
import { claimConflict } from "./bindings.ts";
type Item = Prisma.MediaItemGetPayload<{
  include: { parent: { include: { parent: true } } };
}>;
export function relevantRecordWhere(
  media: Item[],
): Prisma.MigrationRecordWhereInput {
  const roots = [
    ...new Map(
      media
        .flatMap((item) => [item, item.parent, item.parent?.parent])
        .filter((item) => item !== null && item !== undefined)
        .filter((item) => item.kind === "movie" || item.kind === "series")
        .map((item) => [item.id, item]),
    ).values(),
  ];
  const matches: Prisma.MigrationRecordWhereInput[] = roots.flatMap((root) =>
    Object.entries(catalogIdentity(root)).map(([key, value]) => ({
      AND: [
        { payload: { path: ["externalIds", key], equals: value } },
        {
          payload: {
            path: ["scope"],
            ...(root.kind === "movie" ? { equals: "movie" } : { not: "movie" }),
          },
        },
      ],
    })),
  );
  return {
    kind: "request",
    OR: [...matches, { payload: { path: ["externalIds"], equals: {} } }],
  };
}
export function parseStoredClaim(
  stored: Prisma.MigrationRecordGetPayload<{ include: { capture: true } }>,
) {
  const record = MigrationRecordSchema.parse(stored.payload);
  if (
    snapshotHash(z.json().parse(record)) !== stored.observationHash ||
    recordKey(
      {
        sourceKind: SourceKindSchema.parse(stored.capture.sourceKind),
        sourceInstanceId: stored.capture.sourceInstanceId,
      },
      record,
    ) !== stored.provenanceKey
  )
    throw claimConflict("Stored claim evidence changed");
  return record;
}

export function parseRecoveryClaimProjection(input: {
  stored: Prisma.MigrationRecordGetPayload<{ include: { capture: true } }>;
  requesterSourceId: string;
  binding: { id: string; revision: number; userId: string };
  latestBindingRevision: number;
  mediaIds: string[];
  outsideMediaIds: string[];
  sourceScope: string;
  seasons: number[];
}) {
  const { stored, binding } = input;
  return RecoveryClaimProjectionSchema.parse({
    captureId: stored.captureId,
    captureHash: stored.capture.manifestHash,
    sourceKind: stored.capture.sourceKind,
    sourceInstanceId: stored.capture.sourceInstanceId,
    provenanceKey: stored.provenanceKey,
    recordDigest: stored.observationHash,
    requesterSourceId: input.requesterSourceId,
    bindingId: binding.id,
    bindingRevision: binding.revision,
    latestBindingRevision: input.latestBindingRevision,
    userId: binding.userId,
    mediaIds: input.mediaIds,
    outsideMediaIds: input.outsideMediaIds,
    sourceScope: input.sourceScope,
    seasons: input.seasons,
  });
}
