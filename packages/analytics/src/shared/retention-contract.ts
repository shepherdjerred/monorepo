import { z } from "zod";

export const DEFAULT_EVENTS_RETENTION_DAYS = 365;
export const MAX_RETENTION_SAMPLE_IDS = 20;

const RETENTION_TARGETS = ["events", "console_telemetry"] as const;

export const RetentionPruneRequestSchema = z
  .strictObject({
    target: z.enum(RETENTION_TARGETS).default("events"),
    retentionDays: z.number().int().min(1).max(3650).optional(),
    batchSize: z.number().int().min(1).max(5000).default(500),
    dryRun: z.boolean().default(true),
    siteKey: z.string().min(1).max(64).optional(),
    excludedSiteKeys: z.array(z.string().min(1).max(64)).max(200).default([]),
    excludedConsoles: z.array(z.string().min(1).max(64)).max(200).default([]),
    excludedIds: z.array(z.uuid()).max(500).default([]),
  })
  .superRefine((payload, ctx) => {
    if (
      payload.target === "console_telemetry" &&
      (payload.siteKey !== undefined || payload.excludedSiteKeys.length > 0)
    ) {
      ctx.addIssue({
        code: "custom",
        message:
          "siteKey and excludedSiteKeys are only valid when target is 'events'",
        path: [payload.siteKey === undefined ? "excludedSiteKeys" : "siteKey"],
      });
    }
    if (payload.target === "events" && payload.excludedConsoles.length > 0) {
      ctx.addIssue({
        code: "custom",
        message:
          "excludedConsoles is only valid when target is 'console_telemetry'",
        path: ["excludedConsoles"],
      });
    }
  });
export type RetentionPruneRequest = z.infer<typeof RetentionPruneRequestSchema>;

export const RetentionPruneResultSchema = z.strictObject({
  target: z.enum(RETENTION_TARGETS),
  dryRun: z.boolean(),
  retentionDays: z.number().int().positive(),
  cutoff: z.iso.datetime(),
  batchSize: z.number().int().positive(),
  matchedCount: z.number().int().nonnegative(),
  deletedCount: z.number().int().nonnegative(),
  hasMore: z.boolean(),
  sampleIds: z.array(z.string()).max(MAX_RETENTION_SAMPLE_IDS),
});
export type RetentionPruneResult = z.infer<typeof RetentionPruneResultSchema>;

export function buildRetentionResult(params: {
  readonly target: RetentionPruneResult["target"];
  readonly dryRun: boolean;
  readonly retentionDays: number;
  readonly cutoff: Date;
  readonly batchSize: number;
  readonly matchedCount: number;
  readonly deletedCount: number;
  readonly hasMore: boolean;
  readonly ids: readonly string[];
}): RetentionPruneResult {
  return {
    target: params.target,
    dryRun: params.dryRun,
    retentionDays: params.retentionDays,
    cutoff: params.cutoff.toISOString(),
    batchSize: params.batchSize,
    matchedCount: params.matchedCount,
    deletedCount: params.deletedCount,
    hasMore: params.hasMore,
    sampleIds: params.ids.slice(0, MAX_RETENTION_SAMPLE_IDS),
  };
}
