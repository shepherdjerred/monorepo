import { z } from "zod";

const ErrorDetailSchema = z.object({
  message: z.string().optional(),
  code: z.string().optional(),
  type: z.string().optional(),
});

// The Realtime SDK emits `error` events whose payload is usually a plain object
// (an OpenAI error envelope), not an `Error`. `String(event.error)` on that
// collapses to the useless "[object Object]", erasing the message/code/type we
// need to act on (auth, model access, quota, rate limit, …). This recovers the
// real detail, tolerating both a flat envelope and a nested `{ error: {...} }`.
const RealtimeErrorPayloadSchema = z.object({
  message: z.string().optional(),
  code: z.string().optional(),
  type: z.string().optional(),
  error: ErrorDetailSchema.optional(),
});

function formatDetail(
  detail: z.infer<typeof ErrorDetailSchema>,
): string | null {
  if (detail.message === undefined || detail.message.length === 0) return null;
  const parts = [detail.message];
  if (detail.code !== undefined) parts.push(`(code=${detail.code})`);
  if (detail.type !== undefined) parts.push(`(type=${detail.type})`);
  return parts.join(" ");
}

/** Turn an unknown Realtime error payload into an `Error` that keeps its detail. */
export function realtimeErrorToError(raw: unknown): Error {
  if (raw instanceof Error) return raw;
  const parsed = RealtimeErrorPayloadSchema.safeParse(raw);
  if (parsed.success) {
    const formatted =
      formatDetail(parsed.data.error ?? {}) ?? formatDetail(parsed.data);
    if (formatted !== null) return new Error(formatted);
  }
  return new Error(safeStringify(raw) ?? "Unknown Realtime error");
}

const OpenAIErrorShapeSchema = z.object({
  type: z.unknown().optional(),
  code: z.unknown().optional(),
});

/** A provider identifier such as `server_error`; anything else is reported, never echoed. */
function errorIdentifier(value: unknown): string {
  if (value === undefined || value === null) return "missing";
  return typeof value === "string" && /^[\w.-]{1,64}$/u.test(value)
    ? value
    : "unrecognized";
}

/**
 * A Realtime `input_audio_transcription.failed` event, carrying only the OpenAI error's `type` and
 * `code` identifiers. The provider's free-text message is never kept, so the error is safe to log,
 * report, and record in a capture manifest without exposing speech content.
 */
export class OpenAIInputTranscriptionError extends Error {
  readonly errorType: string;
  readonly errorCode: string;

  constructor(providerError: unknown) {
    const parsed = OpenAIErrorShapeSchema.safeParse(providerError);
    const errorType = errorIdentifier(parsed.data?.type);
    const errorCode = errorIdentifier(parsed.data?.code);
    super(
      `OpenAI input transcription failed (type=${errorType}, code=${errorCode})`,
    );
    this.name = "OpenAIInputTranscriptionError";
    this.errorType = errorType;
    this.errorCode = errorCode;
  }
}

/** JSON.stringify that never throws (bigint) and reports absence honestly. */
function safeStringify(value: unknown): string | undefined {
  try {
    return JSON.stringify(value);
  } catch {
    return undefined;
  }
}
