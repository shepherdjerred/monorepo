import { z } from "zod";

export const BatchUsageWireSchema = z.object({
  input_tokens: z.number().int().nonnegative(),
  output_tokens: z.number().int().nonnegative(),
  cache_creation_input_tokens: z.number().int().nonnegative().nullish(),
  cache_read_input_tokens: z.number().int().nonnegative().nullish(),
  cache_creation: z
    .object({
      ephemeral_5m_input_tokens: z.number().int().nonnegative().optional(),
      ephemeral_1h_input_tokens: z.number().int().nonnegative().optional(),
    })
    .nullish(),
  server_tool_use: z
    .object({
      web_search_requests: z.number().int().nonnegative().optional(),
    })
    .nullish(),
});

export const BatchTextBlockSchema = z.object({
  type: z.literal("text"),
  text: z.string(),
});

export const BatchToolUseBlockSchema = z.object({
  type: z.literal("tool_use"),
  id: z.string(),
  name: z.string(),
  input: z.unknown().default({}),
});

const BatchContentBlockWireSchema = z.union([
  z.object({ type: z.literal("text"), text: z.string() }),
  z.object({
    type: z.literal("tool_use"),
    id: z.string(),
    name: z.string(),
    input: z.unknown(),
  }),
  // Thinking and other block types carry no answer; they are not replayed.
  z.object({ type: z.string() }).loose(),
]);

export const BatchResultLineSchema = z.object({
  custom_id: z.string(),
  result: z.discriminatedUnion("type", [
    z.object({
      type: z.literal("succeeded"),
      message: z.object({
        content: z.array(BatchContentBlockWireSchema),
        stop_reason: z.string().nullable(),
        usage: BatchUsageWireSchema,
      }),
    }),
    z.object({
      type: z.literal("errored"),
      error: z.unknown(),
    }),
    z.object({ type: z.literal("canceled") }),
    z.object({ type: z.literal("expired") }),
  ]),
});

export const BatchStatusSchema = z.object({
  id: z.string(),
  processing_status: z.enum(["in_progress", "canceling", "ended"]),
  results_url: z.string().nullish(),
  request_counts: z
    .object({
      processing: z.number().int(),
      succeeded: z.number().int(),
      errored: z.number().int(),
      canceled: z.number().int(),
      expired: z.number().int(),
    })
    .optional(),
});
