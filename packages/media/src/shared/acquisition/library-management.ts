import { z } from "zod";
import {
  AcquisitionIdentitySnapshotSchema,
  CanonicalIdentitySchema,
} from "./identity.ts";
import { SeriesPackSourceV1Schema } from "./series-pack-v1.ts";
import { LibraryMonitoringMaskSchema } from "#shared/acquisition/monitoring-mask.ts";

const Hash = z.string().regex(/^[a-f0-9]{64}$/u);
const Targets = z
  .array(
    z.strictObject({ mediaId: z.uuid(), generation: z.int().nonnegative() }),
  )
  .min(1)
  .max(100)
  .refine(
    (targets) =>
      targets.every(
        (target, index) =>
          index === 0 || (targets[index - 1]?.mediaId ?? "") < target.mediaId,
      ),
    "Library management targets must be sorted and distinct",
  );

/** Current household policy derives from a real initial-library approval, independently of personal requests. */
export const LibraryEpisodeManagementV1Schema = z.strictObject({
  schemaVersion: z.literal(1),
  kind: z.literal("library_series_management"),
  seriesId: z.uuid(),
  receiptId: z.uuid(),
  planId: z.uuid(),
  planHash: Hash,
  selectionHash: Hash,
  actorId: z.uuid(),
  serverMachineId: z.string().min(1),
  sectionId: z.string().min(1),
  association: z.strictObject({ evidenceId: z.uuid(), associationHash: Hash }),
  profileId: z.uuid(),
  profileVersionAtCapture: z.int().nonnegative(),
  rootGenerationAtCapture: z.int().nonnegative().nullable(),
  birthEpoch: z.int().nonnegative(),
  targets: Targets,
});

/** An explicitly selected captured series, rather than inferred permission from its imported episodes. */
export const LibrarySeriesManagementV2Schema =
  LibraryEpisodeManagementV1Schema.extend({
    schemaVersion: z.literal(2),
    policyScope: z.literal("series"),
    includeSpecials: z.boolean(),
    monitoringMask: LibraryMonitoringMaskSchema.optional(),
    rootGenerationAtCapture: z.int().positive(),
  });
/** Existing leaves may retain several actual approvals without granting future episodes. */
export const LibraryBatchManagementV3Schema =
  LibraryEpisodeManagementV1Schema.pick({
    kind: true,
    seriesId: true,
    serverMachineId: true,
    sectionId: true,
    profileId: true,
    profileVersionAtCapture: true,
    birthEpoch: true,
    targets: true,
  })
    .extend({
      schemaVersion: z.literal(3),
      policyScope: z.literal("episodes"),
      approvals: z.array(LibraryEpisodeManagementV1Schema).min(2).max(25),
    })
    .refine((proof) => {
      const targets = proof.approvals
        .flatMap((approval) => approval.targets)
        .sort((a, b) => a.mediaId.localeCompare(b.mediaId));
      return (
        targets.length === proof.targets.length &&
        targets.every(
          (target, index) =>
            target.mediaId === proof.targets[index]?.mediaId &&
            target.generation === proof.targets[index].generation,
        ) &&
        proof.approvals.every(
          (approval, index) =>
            (index === 0 ||
              (proof.approvals[index - 1]?.receiptId ?? "") <
                approval.receiptId) &&
            approval.seriesId === proof.seriesId &&
            approval.serverMachineId === proof.serverMachineId &&
            approval.sectionId === proof.sectionId &&
            approval.profileId === proof.profileId &&
            approval.profileVersionAtCapture ===
              proof.profileVersionAtCapture &&
            approval.birthEpoch === proof.birthEpoch,
        )
      );
    }, "Library batch policy needs complete disjoint coverage and one current series/profile/access scope");
export const LibrarySeriesManagementSchema = z.discriminatedUnion(
  "schemaVersion",
  [
    LibraryEpisodeManagementV1Schema,
    LibrarySeriesManagementV2Schema,
    LibraryBatchManagementV3Schema,
  ],
);

/** Additive identity: literal request-sponsored v1 and movie v2/v3 records retain their original shapes. */
export const ManagedSeriesAcquisitionIdentitySchema = z
  .strictObject({
    schemaVersion: z.literal(4),
    source: AcquisitionIdentitySnapshotSchema.shape.source,
    proof: AcquisitionIdentitySnapshotSchema.shape.proof,
    canonical: CanonicalIdentitySchema.options[1],
    coverage: z.array(z.uuid()).min(1).max(100),
    birthEpoch: z.int().nonnegative(),
    management: LibrarySeriesManagementSchema,
  })
  .refine(
    (identity) =>
      identity.canonical.coordinates.seriesId ===
        identity.management.seriesId &&
      identity.birthEpoch === identity.management.birthEpoch &&
      identity.coverage.length === identity.management.targets.length &&
      identity.coverage.every(
        (id, index) => id === identity.management.targets[index]?.mediaId,
      ),
    "Library acquisition must retain its exact series and managed coverage",
  );

/** Only a separately retained source interpretation changes TV pack coverage. Original schemas stay literal. */
export const SeriesPackPersonalIdentityV1Schema =
  AcquisitionIdentitySnapshotSchema.extend({
    source: SeriesPackSourceV1Schema,
    canonical: CanonicalIdentitySchema.options[1],
  });
export const SeriesPackManagedIdentityV1Schema =
  ManagedSeriesAcquisitionIdentitySchema.safeExtend({
    source: SeriesPackSourceV1Schema,
  });

export const DefaultAcquisitionIdentitySchema = z.union([
  AcquisitionIdentitySnapshotSchema,
  ManagedSeriesAcquisitionIdentitySchema,
  SeriesPackPersonalIdentityV1Schema,
  SeriesPackManagedIdentityV1Schema,
]);
export type DefaultAcquisitionIdentity = z.infer<
  typeof DefaultAcquisitionIdentitySchema
>;
export type LibrarySeriesManagement = z.infer<
  typeof LibrarySeriesManagementSchema
>;

export function managedSeriesIdentity(raw: unknown) {
  if (raw === null) return null;
  const identity = DefaultAcquisitionIdentitySchema.parse(raw);
  return identity.schemaVersion === 4 ? identity : null;
}

export function seriesPackIdentityV1(raw: unknown) {
  if (raw === null) return null;
  const identity = DefaultAcquisitionIdentitySchema.parse(raw);
  return "seriesPackV1" in identity.source ? identity : null;
}
