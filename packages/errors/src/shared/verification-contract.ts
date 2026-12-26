import { z } from "zod";

/** Maximum accepted size for a single uploaded source map JSON document (10 MiB). */
export const MAX_SOURCE_MAP_BYTES = 10 * 1024 * 1024;

export const IngestCheckInInputSchema = z.object({
  component: z.string().trim().min(1).max(150),
  release: z.string().trim().min(1).max(250),
  environment: z.string().trim().min(1).max(100).default("production"),
  checkedInAt: z.iso.datetime().optional(),
});

export const AdminCheckInInputSchema = IngestCheckInInputSchema.extend({
  project: z.union([z.number().int().positive(), z.string().trim().min(1)]),
});
export type AdminCheckInInput = z.infer<typeof AdminCheckInInputSchema>;

export const CheckInItemSchema = z.object({
  id: z.uuid(),
  projectId: z.number().int().positive(),
  projectSlug: z.string(),
  component: z.string(),
  release: z.string(),
  environment: z.string(),
  checkedInAt: z.string(),
});
export type CheckInItem = z.infer<typeof CheckInItemSchema>;

const VerificationFilterQuerySchema = z.object({
  project: z.string().trim().min(1).optional(),
  component: z.string().trim().min(1).optional(),
  release: z.string().trim().min(1).optional(),
  environment: z.string().trim().min(1).optional(),
});

export const CheckInListQuerySchema = VerificationFilterQuerySchema;
export type CheckInListQuery = z.infer<typeof CheckInListQuerySchema>;

export const CheckInListResponseSchema = z.object({
  items: z.array(CheckInItemSchema),
});
export type CheckInListResponse = z.infer<typeof CheckInListResponseSchema>;

export const SelfTestReceivedFieldsSchema = z.object({
  hasException: z.boolean(),
  hasMessage: z.boolean(),
  hasRelease: z.boolean(),
  hasEnvironment: z.boolean(),
  hasComponent: z.boolean(),
  hasTraceId: z.boolean(),
  hasStacktrace: z.boolean(),
  tagKeys: z.array(z.string()),
});
export type SelfTestReceivedFields = z.infer<
  typeof SelfTestReceivedFieldsSchema
>;

export const SelfTestVerificationItemSchema = z.object({
  id: z.uuid(),
  projectId: z.number().int().positive(),
  projectSlug: z.string(),
  eventId: z.string(),
  component: z.string(),
  release: z.string(),
  environment: z.string(),
  receivedFields: SelfTestReceivedFieldsSchema,
  verifiedAt: z.string(),
});
export type SelfTestVerificationItem = z.infer<
  typeof SelfTestVerificationItemSchema
>;

export const SelfTestListQuerySchema = VerificationFilterQuerySchema;
export type SelfTestListQuery = z.infer<typeof SelfTestListQuerySchema>;

export const SelfTestListResponseSchema = z.object({
  items: z.array(SelfTestVerificationItemSchema),
});
export type SelfTestListResponse = z.infer<typeof SelfTestListResponseSchema>;

export const UploadSourceMapInputSchema = z.object({
  project: z.union([z.number().int().positive(), z.string().trim().min(1)]),
  release: z.string().trim().min(1).max(250),
  fileUrl: z.string().trim().min(1).max(1000),
  map: z.union([z.string().min(2), z.record(z.string(), z.unknown())]),
});

export const SourceMapSummarySchema = z.object({
  id: z.uuid(),
  projectId: z.number().int().positive(),
  projectSlug: z.string(),
  release: z.string(),
  fileUrl: z.string(),
  sizeBytes: z.number().int().nonnegative(),
  updatedAt: z.string(),
});
export type SourceMapSummary = z.infer<typeof SourceMapSummarySchema>;

export const SourceMapListQuerySchema = z.object({
  project: z.string().trim().min(1).optional(),
  release: z.string().trim().min(1).optional(),
});
export type SourceMapListQuery = z.infer<typeof SourceMapListQuerySchema>;

export const SourceMapListResponseSchema = z.object({
  items: z.array(SourceMapSummarySchema),
});
export type SourceMapListResponse = z.infer<typeof SourceMapListResponseSchema>;
