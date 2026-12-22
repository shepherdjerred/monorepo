import { z } from "zod";
import { PublicationHashSchema as Hash } from "./effects.ts";
import { PublicationSubtitleLineageSchema } from "./subtitle-lineage.ts";

export const NativePhysicalGrantReferenceSchema = z.strictObject({
  kind: z.literal("prior_native_binding"),
  receiptLifecycle: z.enum(["published", "superseded_archive"]),
  receiptId: z.uuid(),
  planHash: Hash,
  assetId: z.uuid(),
  bindingHash: Hash,
  physicalEvidenceHash: Hash,
  subtitleLineage: PublicationSubtitleLineageSchema.optional(),
});
export const CompensationPhysicalReferenceSchema = z.strictObject({
  kind: z.literal("compensation_completion"),
  continuationId: z.uuid(),
  receiptId: z.uuid(),
  planHash: Hash,
  descriptorHash: Hash,
  completionHash: Hash,
  assetId: z.uuid(),
  bindingHash: Hash,
  physicalEvidenceHash: Hash,
  subtitleLineage: PublicationSubtitleLineageSchema.optional(),
});
export const PublicationTransitionReferenceSchema = z.strictObject({
  kind: z.literal("publication_transition_binding"),
  transitionId: z.uuid(),
  intentHash: Hash,
  outcomeHash: Hash,
  assetId: z.uuid(),
  bindingHash: Hash,
  physicalEvidenceHash: Hash,
  subtitleLineage: PublicationSubtitleLineageSchema.optional(),
});
export const PublicationAuthorityReferenceSchema = z.discriminatedUnion(
  "kind",
  [
    NativePhysicalGrantReferenceSchema,
    CompensationPhysicalReferenceSchema,
    PublicationTransitionReferenceSchema,
  ],
);
export type PublicationAuthorityReference = z.infer<
  typeof PublicationAuthorityReferenceSchema
>;
