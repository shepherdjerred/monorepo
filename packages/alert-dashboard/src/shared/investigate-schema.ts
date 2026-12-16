import { z } from "zod";

export const MAX_INVESTIGATE_LOG_LINES = 500;
export const MAX_INVESTIGATE_TRACES = 100;

export const InvestigateMetricsInputSchema = z.object({
  query: z.string().trim().min(1).max(2000).optional(),
  preset: z.enum(["cpu", "memory", "restarts", "errors"]).optional(),
  service: z.string().trim().max(120).optional(),
  namespace: z.string().trim().max(120).optional(),
  fromMs: z.coerce.number().optional(),
  toMs: z.coerce.number().optional(),
});
export type InvestigateMetricsInput = z.input<
  typeof InvestigateMetricsInputSchema
>;

export const InvestigateMetricsResponseSchema = z.object({
  query: z.string(),
  fromMs: z.number(),
  toMs: z.number(),
  stepSeconds: z.number(),
  series: z.array(
    z.object({
      name: z.string(),
      points: z.array(z.tuple([z.number(), z.number().nullable()])),
    }),
  ),
  grafanaExploreUrl: z.string(),
});
export type InvestigateMetricsResponse = z.infer<
  typeof InvestigateMetricsResponseSchema
>;

export const InvestigateLogsInputSchema = z.object({
  query: z.string().trim().min(1).max(2000).optional(),
  service: z.string().trim().max(120).optional(),
  namespace: z.string().trim().max(120).optional(),
  search: z.string().trim().max(400).optional(),
  fromMs: z.coerce.number().optional(),
  toMs: z.coerce.number().optional(),
  limit: z.coerce
    .number()
    .int()
    .min(1)
    .max(MAX_INVESTIGATE_LOG_LINES)
    .default(200),
  direction: z.enum(["backward", "forward"]).default("backward"),
});
export type InvestigateLogsInput = z.input<typeof InvestigateLogsInputSchema>;

export const InvestigateLogEntrySchema = z.object({
  id: z.string(),
  timestampMs: z.number(),
  severity: z.enum(["error", "warning", "info", "ok", "unknown"]),
  levelLabel: z.string().optional(),
  service: z.string().optional(),
  message: z.string(),
  labels: z.record(z.string(), z.string()).optional(),
  fields: z.record(z.string(), z.unknown()).optional(),
});

export const InvestigateLogsResponseSchema = z.object({
  query: z.string(),
  fromMs: z.number(),
  toMs: z.number(),
  entries: z.array(InvestigateLogEntrySchema),
  grafanaExploreUrl: z.string(),
});
export type InvestigateLogsResponse = z.infer<
  typeof InvestigateLogsResponseSchema
>;

export const InvestigateTracesInputSchema = z.object({
  query: z.string().trim().min(1).max(2000).optional(),
  service: z.string().trim().max(120).optional(),
  status: z.enum(["all", "ok", "error"]).default("all"),
  minDurationMs: z.coerce.number().min(0).max(600_000).optional(),
  fromMs: z.coerce.number().optional(),
  toMs: z.coerce.number().optional(),
  limit: z.coerce.number().int().min(1).max(MAX_INVESTIGATE_TRACES).default(40),
});
export type InvestigateTracesInput = z.input<
  typeof InvestigateTracesInputSchema
>;

export const InvestigateTraceSummarySchema = z.object({
  traceId: z.string(),
  rootServiceName: z.string(),
  rootTraceName: z.string(),
  startedAtMs: z.number(),
  durationMs: z.number(),
  spanCount: z.number().nullable(),
  errorCount: z.number(),
});

export const InvestigateTracesResponseSchema = z.object({
  query: z.string(),
  fromMs: z.number(),
  toMs: z.number(),
  truncated: z.boolean(),
  traces: z.array(InvestigateTraceSummarySchema),
  grafanaExploreUrl: z.string(),
});
export type InvestigateTracesResponse = z.infer<
  typeof InvestigateTracesResponseSchema
>;

export const InvestigateTraceIdSchema = z
  .string()
  .regex(/^(?:[0-9a-f]{16}|[0-9a-f]{32})$/iu, "Invalid trace ID");

export const InvestigateTraceDetailInputSchema = z.object({
  traceId: InvestigateTraceIdSchema,
});

export const InvestigateTraceDetailResponseSchema = z.object({
  traceId: z.string(),
  totalDurationMs: z.number(),
  spans: z.array(
    z.object({
      spanId: z.string(),
      parentSpanId: z.string().nullable(),
      name: z.string(),
      service: z.string(),
      scopeName: z.string().nullable().optional(),
      depth: z.number(),
      offsetMs: z.number(),
      durationMs: z.number(),
      status: z.enum(["ok", "error", "unset"]),
      statusMessage: z.string().nullable().optional(),
      attributes: z.record(z.string(), z.unknown()).optional(),
      resourceAttributes: z.record(z.string(), z.unknown()).optional(),
      events: z
        .array(
          z.object({
            name: z.string(),
            timestampMs: z.number(),
            attributes: z.record(z.string(), z.unknown()).optional(),
          }),
        )
        .optional(),
    }),
  ),
  grafanaExploreUrl: z.string(),
});
export type InvestigateTraceDetailResponse = z.infer<
  typeof InvestigateTraceDetailResponseSchema
>;
