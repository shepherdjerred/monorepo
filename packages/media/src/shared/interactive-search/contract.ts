import { z } from "zod";
import { DateTimeSchema } from "#shared/api.ts";
import { ProviderTierSchema } from "#domain/provider-tier.ts";
import { MatchedFormatSchema } from "./matched-format.ts";

export const VariantMatchSchema = z.object({
  matched: z.boolean(),
  confidence: z.number().min(0).max(1),
  cached: z.boolean(),
});
export type VariantMatch = z.infer<typeof VariantMatchSchema>;

export const InteractiveReleaseCandidateSchema = z.object({
  candidateId: z.string(),
  title: z.string(),
  tracker: z.string(),
  providerId: z.string(),
  providerName: z.string(),
  providerTier: ProviderTierSchema,
  quality: z.string(),
  qualityRank: z.number().int(),
  sizeBytes: z.number().int().nonnegative(),
  seeders: z.number().int().nonnegative().nullable(),
  leechers: z.number().int().nonnegative().nullable(),
  publishDate: z.string().nullable(),
  infoHash: z.string().nullable(),
  downloadUrl: z.string(),
  trashScore: z.number(),
  matchedFormats: z.array(MatchedFormatSchema),
  rejected: z.boolean(),
  rejectionReasons: z.array(z.string()),
  variantMatch: VariantMatchSchema.nullable().optional(),
});
export type InteractiveReleaseCandidate = z.output<
  typeof InteractiveReleaseCandidateSchema
>;

export const InteractiveSearchRequestSchema = z
  .object({
    seasonNumber: z.number().int().nonnegative().optional(),
    episodeNumber: z.number().int().positive().optional(),
    query: z.string().trim().min(1).max(200).optional(),
    includeRejected: z.boolean().default(true),
  })
  .strict();
export type InteractiveSearchRequest = z.infer<
  typeof InteractiveSearchRequestSchema
>;

export const ProviderSearchErrorSchema = z.object({
  providerName: z.string(),
  message: z.string(),
});
export type ProviderSearchError = z.infer<typeof ProviderSearchErrorSchema>;

export const InteractiveSearchResponseSchema = z.object({
  mediaId: z.string(),
  searchedAt: DateTimeSchema,
  providersQueried: z.array(z.string()),
  providerErrors: z.array(ProviderSearchErrorSchema),
  results: z.array(InteractiveReleaseCandidateSchema),
});
export type InteractiveSearchResponse = z.output<
  typeof InteractiveSearchResponseSchema
>;

export const InteractiveGrabRequestSchema = z
  .object({
    candidateId: z.string().min(1).optional(),
    providerId: z.string().min(1).max(100),
    title: z.string().trim().min(1).max(500),
    downloadUrl: z.string().min(1).max(4000),
    infoHash: z.string().nullable().optional(),
    sizeBytes: z.number().int().nonnegative().nullable().optional(),
    force: z.boolean().default(false),
    lockUpgrade: z.boolean().default(false),
    seasonNumber: z.number().int().nonnegative().optional(),
    episodeNumber: z.number().int().positive().optional(),
  })
  .strict();
export type InteractiveGrabRequest = z.infer<
  typeof InteractiveGrabRequestSchema
>;

export const InteractiveGrabResponseSchema = z.object({
  ok: z.literal(true),
  operationId: z.string(),
  upgradeLocked: z.boolean(),
});
export type InteractiveGrabResponse = z.output<
  typeof InteractiveGrabResponseSchema
>;

export const ActiveDownloadItemSchema = z.object({
  id: z.string(),
  attemptId: z.string().nullable(),
  torrentId: z.string().nullable(),
  mediaId: z.string(),
  rootMediaId: z.string(),
  title: z.string(),
  mediaKind: z.string(),
  releaseTitle: z.string(),
  providerId: z.string(),
  providerName: z.string(),
  providerTier: ProviderTierSchema,
  state: z.string(),
  progress: z.number().min(0).max(1),
  downloadSpeedBytesPerSec: z.number().nonnegative().nullable(),
  uploadSpeedBytesPerSec: z.number().nonnegative().nullable(),
  etaSeconds: z.number().int().nonnegative().nullable(),
  sizeBytes: z.number().int().nonnegative().nullable(),
  error: z.string().nullable(),
  updatedAt: DateTimeSchema,
});
export type ActiveDownloadItem = z.output<typeof ActiveDownloadItemSchema>;

export const ActiveDownloadsResponseSchema = z.object({
  asOf: DateTimeSchema,
  items: z.array(ActiveDownloadItemSchema),
});
export type ActiveDownloadsResponse = z.output<
  typeof ActiveDownloadsResponseSchema
>;

export const ProviderTestResponseSchema = z.object({
  ok: z.boolean(),
  latencyMs: z.number().int().nonnegative(),
  message: z.string(),
  sampleCount: z.number().int().nonnegative().optional(),
});
export type ProviderTestResponse = z.output<typeof ProviderTestResponseSchema>;
