import { z } from "zod";
import { ActorInputSchema, ProjectSlugSchema } from "#shared/contract.ts";

const DEFAULT_RETENTION_DAYS = 90;
const DEFAULT_RETENTION_BATCH_SIZE = 100;
const MAX_RETENTION_BATCH_SIZE = 500;
const MAX_RETENTION_SAMPLE_IDS = 20;

const NonNegativeIntSchema = z.number().int().nonnegative();
const UuidSchema = z.uuid();

export const RunRetentionInputSchema = z
  .object({
    actor: ActorInputSchema,
    projectSlug: ProjectSlugSchema.optional(),
    retentionDays: z
      .number()
      .int()
      .min(1)
      .max(3650)
      .default(DEFAULT_RETENTION_DAYS),
    batchSize: z
      .number()
      .int()
      .min(1)
      .max(MAX_RETENTION_BATCH_SIZE)
      .default(DEFAULT_RETENTION_BATCH_SIZE),
    dryRun: z.boolean().default(true),
    excludeIds: z.array(UuidSchema).max(500).default([]),
  })
  .strict();

const RetentionCategoryResultSchema = z.object({
  eligibleCount: NonNegativeIntSchema,
  deletedCount: NonNegativeIntSchema,
  hasMore: z.boolean(),
  sampleIds: z.array(z.string()).max(MAX_RETENTION_SAMPLE_IDS),
});

export const RunRetentionResultSchema = z.object({
  dryRun: z.boolean(),
  retentionDays: z.number().int().positive(),
  cutoff: z.iso.datetime(),
  batchSize: z.number().int().positive(),
  projectSlug: z.string().nullable(),
  scans: RetentionCategoryResultSchema,
  findings: RetentionCategoryResultSchema,
  hasMore: z.boolean(),
});
export type RunRetentionResult = z.infer<typeof RunRetentionResultSchema>;
