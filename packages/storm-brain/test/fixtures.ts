import { z } from "zod";

const CapturedDecisionWireSchema = z
  .object({
    model: z.string(),
    prompt_cache_key: z.string().optional(),
    input: z.array(
      z.union([
        z.object({
          role: z.literal("developer"),
          content: z.array(
            z.object({
              type: z.literal("input_text"),
              text: z.string(),
              prompt_cache_breakpoint: z
                .strictObject({ mode: z.literal("explicit") })
                .optional(),
            }),
          ),
        }),
        z.object({
          role: z.literal("user"),
          content: z.unknown(),
        }),
      ]),
    ),
    questions: z.array(
      z.object({
        type: z.literal("choice"),
        name: z.string(),
        choices: z.array(
          z.object({
            value: z.string(),
            description: z.string().optional(),
          }),
        ),
      }),
    ),
  })
  .strict();

type CapturedDecisionWire = z.infer<typeof CapturedDecisionWireSchema>;

export function parsePromptCachedDecisionWire(
  body: unknown,
  expectedCacheKey: string,
): CapturedDecisionWire {
  const wire = CapturedDecisionWireSchema.parse(body);
  if (wire.model !== "gpt-6-luna") {
    throw new Error(`Expected model gpt-6-luna, got ${wire.model}`);
  }
  if (wire.prompt_cache_key !== expectedCacheKey) {
    throw new Error(
      `Expected prompt_cache_key ${expectedCacheKey}, got ${String(wire.prompt_cache_key)}`,
    );
  }
  const developer = wire.input[0];
  if (
    developer?.role !== "developer" ||
    developer.content[0]?.prompt_cache_breakpoint?.mode !== "explicit"
  ) {
    throw new Error(
      "Expected developer message with explicit prompt_cache_breakpoint",
    );
  }
  if (wire.input[1]?.role !== "user") {
    throw new Error("Expected user message as second decision input item");
  }
  return wire;
}

/** A valid triage request body, fresh per call so tests share no mutation. */
export function triageRequestBody() {
  return {
    ticket: {
      id: 1,
      reporter: "f47ac10b-58cc-4372-a567-0e02b2c3d479",
      categoryId: "grief",
      statusId: "open",
      priorityId: "normal",
      summary: "my wall is gone",
      location: null,
      createdAt: "2017-06-01T12:00:00.000Z",
      updatedAt: "2017-06-01T12:00:00.000Z",
      claimer: null,
      triage: null,
    },
    comments: [],
    reporterHistory: [],
    reporterBanned: false,
    reporterRecentChat: [],
  };
}
