import path from "node:path";
import { createAudioTranscription } from "@shepherdjerred/llm-runtime";
import type { Context, Hono } from "hono";
import { baseMediaType } from "#src/server/attachments.ts";
import type { IrisRouterContext } from "#src/server/router-helpers.ts";

export const MAX_TRANSCRIBE_BYTES = 15 * 1024 * 1024;
const TRANSCRIBE_MODEL = "gpt-transcribe";
const SIZE_ERROR = "Audio must be between 1 byte and 15 MiB";

const AUDIO_EXT_TO_TYPE: Readonly<Record<string, string>> = {
  ".webm": "audio/webm",
  ".mp3": "audio/mpeg",
  ".mpga": "audio/mpeg",
  ".mpeg": "audio/mpeg",
  ".mp4": "audio/mp4",
  ".m4a": "audio/mp4",
  ".wav": "audio/wav",
  ".ogg": "audio/ogg",
  ".oga": "audio/ogg",
  ".opus": "audio/opus",
  ".flac": "audio/flac",
  ".aac": "audio/aac",
};

const AUDIO_TYPE_TO_EXT: Readonly<Record<string, string>> = {
  "audio/webm": ".webm",
  "audio/mpeg": ".mp3",
  "audio/mp3": ".mp3",
  "audio/mp4": ".m4a",
  "audio/m4a": ".m4a",
  "audio/x-m4a": ".m4a",
  "audio/wav": ".wav",
  "audio/x-wav": ".wav",
  "audio/wave": ".wav",
  "audio/ogg": ".ogg",
  "audio/opus": ".ogg",
  "audio/flac": ".flac",
  "audio/aac": ".aac",
};

type ParsedAudioPayload =
  | {
      readonly ok: true;
      readonly bytes: Uint8Array<ArrayBuffer>;
      readonly mediaType: string;
      readonly filename: string;
    }
  | {
      readonly ok: false;
      readonly status: 400 | 413 | 415;
      readonly error: string;
    };

function resolveAudioMediaType(rawType: string, filename: string): string {
  const base = baseMediaType(rawType);
  const ext = path.extname(filename).toLowerCase();
  // Bun's FormData parser rewrites `audio/webm` parts named `*.webm` to `video/webm`.
  if (base === "video/webm" && ext === ".webm") return "audio/webm";
  if (base !== "" && base !== "application/octet-stream") return base;
  return AUDIO_EXT_TO_TYPE[ext] ?? base;
}

function ensureAudioFilename(rawName: string, mediaType: string): string {
  const cleaned = path.basename(rawName.trim());
  const ext = path.extname(cleaned).toLowerCase();
  if (cleaned !== "" && AUDIO_EXT_TO_TYPE[ext] !== undefined) {
    return cleaned;
  }
  const inferredExt = AUDIO_TYPE_TO_EXT[mediaType] ?? ".webm";
  return cleaned === "" || cleaned === "blob"
    ? `recording${inferredExt}`
    : `${cleaned}${inferredExt}`;
}

function isInvalidAudioSize(size: number): boolean {
  return size === 0 || size > MAX_TRANSCRIBE_BYTES;
}

function unsupportedTypeResult(mediaType: string): ParsedAudioPayload {
  return {
    ok: false,
    status: 415,
    error: `Unsupported audio media type: ${mediaType || "unknown"}`,
  };
}

async function parseMultipartAudio(c: Context): Promise<ParsedAudioPayload> {
  let form: FormData;
  try {
    form = await c.req.formData();
  } catch {
    return { ok: false, status: 400, error: "Invalid multipart form data" };
  }
  const entry = form.get("file");
  if (!(entry instanceof File)) {
    return { ok: false, status: 400, error: "Missing file field" };
  }
  const mediaType = resolveAudioMediaType(entry.type, entry.name);
  if (!mediaType.startsWith("audio/")) {
    return unsupportedTypeResult(mediaType);
  }
  if (isInvalidAudioSize(entry.size)) {
    return { ok: false, status: 413, error: SIZE_ERROR };
  }
  const bytes = new Uint8Array(await entry.arrayBuffer());
  if (isInvalidAudioSize(bytes.byteLength)) {
    return { ok: false, status: 413, error: SIZE_ERROR };
  }
  return {
    ok: true,
    bytes,
    mediaType,
    filename: ensureAudioFilename(entry.name, mediaType),
  };
}

async function parseRawAudio(
  c: Context,
  contentType: string,
): Promise<ParsedAudioPayload> {
  const mediaType = baseMediaType(contentType);
  if (!mediaType.startsWith("audio/")) {
    return unsupportedTypeResult(mediaType);
  }
  const declaredLen = Number(c.req.header("Content-Length") ?? "");
  if (Number.isFinite(declaredLen) && declaredLen > MAX_TRANSCRIBE_BYTES) {
    return { ok: false, status: 413, error: SIZE_ERROR };
  }
  const bytes = new Uint8Array(await c.req.arrayBuffer());
  if (isInvalidAudioSize(bytes.byteLength)) {
    return { ok: false, status: 413, error: SIZE_ERROR };
  }
  return {
    ok: true,
    bytes,
    mediaType,
    filename: ensureAudioFilename(
      c.req.header("X-Iris-Filename") ?? "",
      mediaType,
    ),
  };
}

function parseTranscribeRequest(c: Context): Promise<ParsedAudioPayload> {
  const contentType = (c.req.header("Content-Type") ?? "").toLowerCase();
  if (contentType.startsWith("multipart/form-data")) {
    return parseMultipartAudio(c);
  }
  return parseRawAudio(c, contentType);
}

export function registerTranscribeRoutes(
  app: Hono,
  ctx: IrisRouterContext,
): void {
  app.post("/api/transcribe", async (c) => {
    const parsed = await parseTranscribeRequest(c);
    if (!parsed.ok) {
      return c.json({ error: parsed.error }, parsed.status);
    }

    if (ctx.config.fixtureMode) {
      return c.json({ text: "Fixture voice transcript." });
    }

    try {
      const transcribe = createAudioTranscription({
        credentials: {
          gateway: {
            url: ctx.config.llmGatewayUrl,
            apiKey: ctx.config.llmGatewayApiKey,
            caller: "iris",
            host: ctx.config.hostName,
          },
        },
        model: TRANSCRIBE_MODEL,
      });
      const result = await transcribe({
        audioBytes: parsed.bytes,
        audioMimeType: parsed.mediaType,
        filename: parsed.filename,
        signal: c.req.raw.signal,
      });
      return c.json({ text: result.text });
    } catch (error: unknown) {
      const message =
        error instanceof Error ? error.message : "Audio transcription failed";
      return c.json({ error: message }, 502);
    }
  });
}
