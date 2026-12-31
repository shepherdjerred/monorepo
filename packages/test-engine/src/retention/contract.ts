import { z } from "zod";

export const DEFAULT_RETENTION_DAYS = 30;
export const DEFAULT_RETENTION_BATCH_LIMIT = 500;
export const MAX_RETENTION_BATCH_LIMIT = 5000;
export const MAX_RETENTION_SAMPLE_IDS = 20;

const MS_PER_DAY = 86_400_000;

export const RetentionPruneRequestSchema = z.strictObject({
  retentionDays: z
    .number()
    .int()
    .min(1)
    .max(3650)
    .default(DEFAULT_RETENTION_DAYS),
  batchLimit: z
    .number()
    .int()
    .min(1)
    .max(MAX_RETENTION_BATCH_LIMIT)
    .default(DEFAULT_RETENTION_BATCH_LIMIT),
  dryRun: z.boolean().default(true),
  excludedRunIds: z.array(z.string().min(1)).max(500).default([]),
});
export type RetentionPruneRequest = z.infer<typeof RetentionPruneRequestSchema>;

export const RetentionPruneResultSchema = z.strictObject({
  dryRun: z.boolean(),
  retentionDays: z.number().int().positive(),
  cutoff: z.iso.datetime(),
  batchLimit: z.number().int().positive(),
  matchedRunCount: z.number().int().nonnegative(),
  deletedRunCount: z.number().int().nonnegative(),
  matchedExecutionCount: z.number().int().nonnegative(),
  deletedExecutionCount: z.number().int().nonnegative(),
  hasMore: z.boolean(),
  sampleRunIds: z.array(z.string()).max(MAX_RETENTION_SAMPLE_IDS),
});
export type RetentionPruneResult = z.infer<typeof RetentionPruneResultSchema>;

export function computeRetentionCutoff(retentionDays: number, now: Date): Date {
  return new Date(now.getTime() - retentionDays * MS_PER_DAY);
}

export function buildRetentionResult(params: {
  readonly dryRun: boolean;
  readonly retentionDays: number;
  readonly cutoff: Date;
  readonly batchLimit: number;
  readonly matchedRunCount: number;
  readonly deletedRunCount: number;
  readonly matchedExecutionCount: number;
  readonly deletedExecutionCount: number;
  readonly hasMore: boolean;
  readonly runIds: readonly string[];
}): RetentionPruneResult {
  return {
    dryRun: params.dryRun,
    retentionDays: params.retentionDays,
    cutoff: params.cutoff.toISOString(),
    batchLimit: params.batchLimit,
    matchedRunCount: params.matchedRunCount,
    deletedRunCount: params.deletedRunCount,
    matchedExecutionCount: params.matchedExecutionCount,
    deletedExecutionCount: params.deletedExecutionCount,
    hasMore: params.hasMore,
    sampleRunIds: params.runIds.slice(0, MAX_RETENTION_SAMPLE_IDS),
  };
}
