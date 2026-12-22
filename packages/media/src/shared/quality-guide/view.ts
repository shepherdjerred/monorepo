import { z } from "zod";
import { QualityRulesSchema } from "#shared/api.ts";
import {
  GuideKindSchema,
  GuideOverridesSchema,
  QualityGuideVariantSchema,
} from "./contract.ts";

export const QualityGuidePreviewResultSchema = z.object({
  kind: GuideKindSchema,
  variant: QualityGuideVariantSchema.default("trash"),
  name: z.string(),
  revision: z.string(),
  contentHash: z.string(),
  rules: QualityRulesSchema,
});
export const QualityGuideSyncSchema = z.object({
  status: z.enum(["updated", "unchanged", "deferred", "failed"]),
  at: z.iso.datetime(),
  revision: z.string().nullable(),
  reason: z.string().nullable(),
});
export const QualityGuideStatusSchema = z
  .array(
    z.object({
      id: z.uuid(),
      name: z.string(),
      version: z.int().nonnegative(),
      kind: GuideKindSchema,
      variant: QualityGuideVariantSchema.default("trash"),
      revision: z.string(),
      contentHash: z.string(),
      lastSync: QualityGuideSyncSchema.nullable(),
      scoreOverrides: GuideOverridesSchema,
    }),
  )
  .max(25);
export const QualityGuideApplyResultSchema = z.strictObject({
  profileId: z.uuid(),
  version: z.int().nonnegative(),
  status: z.literal("completed"),
});
export const GuideFormatCatalogEntrySchema = z.strictObject({
  trashId: z.string().regex(/^[a-f0-9]{32}$/u),
  name: z.string().min(1).max(200),
  category: z.string().min(1).max(60),
  defaultScore: z.int().nullable(),
});
export type GuideFormatCatalogEntry = z.infer<
  typeof GuideFormatCatalogEntrySchema
>;
export const QualityGuideFormatCatalogSchema = z.strictObject({
  movie: z.array(GuideFormatCatalogEntrySchema).max(200),
  series: z.array(GuideFormatCatalogEntrySchema).max(200),
});
export type QualityGuideFormatCatalog = z.infer<
  typeof QualityGuideFormatCatalogSchema
>;
