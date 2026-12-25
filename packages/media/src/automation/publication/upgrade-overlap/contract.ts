import { z } from "zod";
import { PublicationHashSchema } from "#shared/publication-proof/effects.ts";
import {
  PlexAccessSchema,
  PlexDecimalIdSchema,
} from "#shared/plex-events/contract.ts";
import {
  PlexBindingScopeSchema,
  PlexPartIdentitySchema,
} from "#automation/publication/association/types.ts";
import { LegacyEpochSchema } from "#shared/legacy-markers.ts";

export const UpgradeOverlapScopeV1Schema = z.strictObject({
  operationId: z.uuid(),
  attemptId: z.uuid(),
  filePlanHash: PublicationHashSchema,
  recoveryEpoch: LegacyEpochSchema,
});
export type UpgradeOverlapScopeV1 = z.infer<typeof UpgradeOverlapScopeV1Schema>;
export const UPGRADE_OVERLAP_BATCH_SIZE = 4;
const BatchIndex = z.int().min(0).max(24);
const CanonicalPath = z.string().min(2).max(4096).startsWith("/");
const Entry = z.strictObject({
  entryOperationId: z.string().min(1).max(100),
  assetId: z.uuid(),
  candidatePath: CanonicalPath,
  predecessorPath: CanonicalPath.nullable(),
});
export const UpgradeExposureV1Schema = UpgradeOverlapScopeV1Schema.extend({
  schemaVersion: z.literal(1),
  batchIndex: BatchIndex,
  entries: z.array(Entry).min(1).max(UPGRADE_OVERLAP_BATCH_SIZE),
});
export type UpgradeExposureV1 = z.infer<typeof UpgradeExposureV1Schema>;

const ReceiptReference = z.strictObject({
  receiptId: z.uuid(),
  receiptHash: PublicationHashSchema,
});
const ObservedPart = z.strictObject({
  ratingKey: PlexDecimalIdSchema,
  part: PlexPartIdentitySchema.extend({
    sizeBytes: z.string().regex(/^[1-9]\d*$/u),
  }),
});
const PredecessorBindingRefSchema = z.strictObject({
  ratingKey: PlexDecimalIdSchema,
  partKey: PlexDecimalIdSchema.nullable(),
  sectionKey: PlexDecimalIdSchema,
  filePath: z.string().min(1).max(4096),
});
const VerifiedMember = z.strictObject({
  scope: PlexBindingScopeSchema,
  predecessor: ObservedPart.nullable(),
  predecessorBinding: PredecessorBindingRefSchema.nullable(),
  candidate: ObservedPart,
});
export const UpgradeOverlapProofV1Schema = UpgradeOverlapScopeV1Schema.extend({
  schemaVersion: z.literal(1),
  exposure: z.array(ReceiptReference).min(1).max(25),
  stateHash: PublicationHashSchema,
  observedAtMs: z.int().positive(),
  verifiedAtMs: z.int().positive(),
  expiresAtMs: z.int().positive(),
  access: PlexAccessSchema,
  inventoryHash: PublicationHashSchema,
  entries: z
    .array(Entry.extend({ members: z.array(VerifiedMember).min(1).max(100) }))
    .min(1)
    .max(100),
}).refine(
  ({ observedAtMs, verifiedAtMs, expiresAtMs }) =>
    observedAtMs <= verifiedAtMs && verifiedAtMs < expiresAtMs,
  "Upgrade observation is outside its authorization window",
);
export type UpgradeOverlapProofV1 = z.infer<typeof UpgradeOverlapProofV1Schema>;

export const UpgradeCanonicalProofV1Schema = UpgradeOverlapScopeV1Schema.extend(
  {
    schemaVersion: z.literal(1),
    overlap: ReceiptReference,
    stateHash: PublicationHashSchema,
    observedAtMs: z.int().positive(),
    verifiedAtMs: z.int().positive(),
    expiresAtMs: z.int().positive(),
    access: PlexAccessSchema,
    inventoryHash: PublicationHashSchema,
    entries: z
      .array(
        z.strictObject({
          entryOperationId: Entry.shape.entryOperationId,
          assetId: Entry.shape.assetId,
          canonicalPath: CanonicalPath,
          aliasPath: CanonicalPath,
          members: z
            .array(
              z.strictObject({
                scope: PlexBindingScopeSchema,
                canonical: ObservedPart,
                alias: ObservedPart.nullable(),
              }),
            )
            .min(1)
            .max(100),
        }),
      )
      .min(1)
      .max(100),
  },
).refine(
  ({ observedAtMs, verifiedAtMs, expiresAtMs }) =>
    observedAtMs <= verifiedAtMs && verifiedAtMs < expiresAtMs,
  "Upgrade canonical observation is outside its authorization window",
);
export type UpgradeCanonicalProofV1 = z.infer<
  typeof UpgradeCanonicalProofV1Schema
>;

export const UpgradeOverlapConsumptionV1Schema =
  UpgradeOverlapScopeV1Schema.extend({
    schemaVersion: z.literal(1),
    proof: ReceiptReference,
    consumedAtMs: z.int().positive(),
  });
