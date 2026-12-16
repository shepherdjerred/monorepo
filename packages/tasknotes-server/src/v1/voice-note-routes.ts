import type { Context, Hono } from "hono";
import { z } from "zod";
import { VoiceNoteStatus } from "../protocol/generated.ts";
import { requireScope, resolveRequestUserId } from "./request-context.ts";
import { UpdateVoiceNoteBodySchema } from "./rest-schemas.ts";
import { authorizeRestRequest, readValidatedJson } from "./task-routes.ts";
import {
  EntityConflictError,
  EntityNotFoundError,
  type FacetStore,
} from "./types.ts";
import type { VoiceNoteProcessor } from "./voice-notes/processor.ts";

export const MAX_VOICE_NOTE_AUDIO_BYTES = 25 * 1024 * 1024;

export const ALLOWED_VOICE_NOTE_MIME_TYPES = new Set([
  "audio/mp4",
  "audio/m4a",
  "audio/x-m4a",
  "audio/mpeg",
  "audio/wav",
  "audio/x-wav",
  "audio/webm",
  "audio/ogg",
]);

export const VoiceNoteListQuerySchema = z.object({
  q: z.string().optional(),
  status: z
    .enum([
      VoiceNoteStatus.Pending,
      VoiceNoteStatus.Processing,
      VoiceNoteStatus.Ready,
      VoiceNoteStatus.Failed,
    ])
    .optional(),
  tag: z.string().optional(),
  include_archived: z.enum(["true", "false"]).optional(),
  include_deleted: z.enum(["true", "false"]).optional(),
  limit: z.coerce.number().int().min(1).max(500).optional(),
  offset: z.coerce.number().int().min(0).optional(),
});

const UploadMetadataSchema = z.object({
  id: z.uuid().optional(),
  recorded_at: z.iso.datetime().optional(),
  duration_seconds: z.coerce.number().min(0).optional(),
  source_device: z.string().trim().min(1).max(120).optional(),
});

function readOptionalFormString(
  formData: FormData,
  key: string,
): string | undefined {
  const value = formData.get(key);
  if (typeof value !== "string") {
    return undefined;
  }
  const trimmed = value.trim();
  return trimmed === "" ? undefined : trimmed;
}

const CONTAINER_MIME_ALIASES: Record<string, string> = {
  // Bun's FormData parser infers MIME type from `.webm`/`.mp4` filenames as
  // video/* even when the multipart Content-Type is audio/webm or audio/mp4.
  "video/webm": "audio/webm",
  "video/mp4": "audio/mp4",
};

function normalizeAudioMimeType(rawMime: string): string {
  const base = rawMime.split(";")[0]?.trim().toLowerCase() ?? "";
  return CONTAINER_MIME_ALIASES[base] ?? base;
}

type ByteRange = { start: number; end: number };

function parseByteRange(
  rangeHeader: string,
  totalLength: number,
): ByteRange | null {
  if (totalLength <= 0) {
    return null;
  }
  const match = /^bytes=(\d*)-(\d*)$/.exec(rangeHeader.trim());
  if (match === null) {
    return null;
  }
  const rawStart = match[1] ?? "";
  const rawEnd = match[2] ?? "";
  if (rawStart === "" && rawEnd === "") {
    return null;
  }
  if (rawStart === "") {
    const suffixLength = Number(rawEnd);
    if (!Number.isInteger(suffixLength) || suffixLength <= 0) {
      return null;
    }
    const start = Math.max(0, totalLength - suffixLength);
    return { start, end: totalLength - 1 };
  }
  const start = Number(rawStart);
  if (!Number.isInteger(start) || start < 0 || start >= totalLength) {
    return null;
  }
  if (rawEnd === "") {
    return { start, end: totalLength - 1 };
  }
  const end = Math.min(Number(rawEnd), totalLength - 1);
  if (!Number.isInteger(end) || end < start) {
    return null;
  }
  return { start, end };
}

function respondVoiceNoteError(c: Context, error: unknown): Response {
  if (error instanceof EntityNotFoundError) {
    return c.json({ error: error.message }, 404);
  }
  if (error instanceof EntityConflictError) {
    return c.json({ error: error.message }, 409);
  }
  if (error instanceof TypeError) {
    return c.json({ error: error.message }, 400);
  }
  throw error;
}

async function handleUploadVoiceNote(
  c: Context,
  baseStore: FacetStore,
  processor: VoiceNoteProcessor | undefined,
  isVoiceNotesEnabled?: () => Promise<boolean>,
): Promise<Response> {
  const auth = authorizeRestRequest(c, baseStore, "write");
  if (!auth.ok) {
    return auth.response;
  }
  if (isVoiceNotesEnabled !== undefined && !(await isVoiceNotesEnabled())) {
    return c.json({ error: "Voice notes are currently disabled" }, 503);
  }

  let formData: FormData;
  try {
    formData = await c.req.formData();
  } catch {
    return c.json({ error: "Invalid multipart/form-data body" }, 400);
  }

  const audioField = formData.get("audio");
  if (!(audioField instanceof File)) {
    return c.json({ error: "Missing required 'audio' file field" }, 400);
  }

  const normalizedMime = normalizeAudioMimeType(audioField.type);
  if (!ALLOWED_VOICE_NOTE_MIME_TYPES.has(normalizedMime)) {
    return c.json(
      {
        error: `Unsupported audio MIME type: ${audioField.type || "(empty)"}`,
      },
      400,
    );
  }

  if (audioField.size === 0) {
    return c.json({ error: "Audio file must not be empty" }, 400);
  }
  if (audioField.size > MAX_VOICE_NOTE_AUDIO_BYTES) {
    return c.json(
      {
        error: `Audio file exceeds maximum size of ${String(MAX_VOICE_NOTE_AUDIO_BYTES)} bytes`,
      },
      413,
    );
  }

  const parsedMeta = UploadMetadataSchema.safeParse({
    id: readOptionalFormString(formData, "id"),
    recorded_at: readOptionalFormString(formData, "recorded_at"),
    duration_seconds: readOptionalFormString(formData, "duration_seconds"),
    source_device: readOptionalFormString(formData, "source_device"),
  });
  if (!parsedMeta.success) {
    return c.json(
      {
        error: "Invalid voice note metadata",
        details: parsedMeta.error.issues,
      },
      400,
    );
  }

  const audioBytes = new Uint8Array(await audioField.arrayBuffer());
  if (audioBytes.byteLength === 0) {
    return c.json({ error: "Audio file must not be empty" }, 400);
  }
  if (audioBytes.byteLength > MAX_VOICE_NOTE_AUDIO_BYTES) {
    return c.json(
      {
        error: `Audio file exceeds maximum size of ${String(MAX_VOICE_NOTE_AUDIO_BYTES)} bytes`,
      },
      413,
    );
  }

  await auth.store.getOrCreateUser(auth.userId);
  try {
    const { voiceNote, created } = await auth.store.createVoiceNote({
      id: parsedMeta.data.id,
      userId: auth.userId,
      status: VoiceNoteStatus.Processing,
      durationSeconds: parsedMeta.data.duration_seconds ?? 0,
      audioMimeType: normalizedMime,
      audioByteSize: audioBytes.byteLength,
      audioBytes,
      sourceDevice: parsedMeta.data.source_device ?? "unknown",
      recordedAt:
        parsedMeta.data.recorded_at === undefined
          ? auth.store.getNow()
          : new Date(parsedMeta.data.recorded_at),
    });

    if (created) {
      processor?.enqueue(voiceNote.id, auth.userId);
    }

    return c.json(voiceNote, created ? 201 : 200);
  } catch (error: unknown) {
    return respondVoiceNoteError(c, error);
  }
}

function requireVoiceNoteWriteContext(
  c: Context,
  baseStore: FacetStore,
):
  | { ok: true; store: FacetStore; userId: string; id: string }
  | { ok: false; response: Response } {
  const auth = authorizeRestRequest(c, baseStore, "write");
  if (!auth.ok) {
    return auth;
  }
  const id = c.req.param("id");
  if (id === undefined || id === "") {
    return {
      ok: false,
      response: c.json({ error: "Voice note not found" }, 404),
    };
  }
  return { ok: true, store: auth.store, userId: auth.userId, id };
}

async function handleUpdateVoiceNote(
  c: Context,
  baseStore: FacetStore,
): Promise<Response> {
  const ctx = requireVoiceNoteWriteContext(c, baseStore);
  if (!ctx.ok) {
    return ctx.response;
  }
  const body = await readValidatedJson(c, UpdateVoiceNoteBodySchema);
  if (!body.ok) {
    return body.response;
  }
  const updated = await ctx.store.updateVoiceNote(ctx.id, ctx.userId, {
    title: body.data.title,
    summary: body.data.summary,
    transcript: body.data.transcript,
    tags: body.data.tags,
    isArchived: body.data.is_archived,
    isDeleted: body.data.is_deleted,
  });
  return updated === null
    ? c.json({ error: "Voice note not found" }, 404)
    : c.json(updated);
}

async function handleStreamVoiceNoteAudio(
  c: Context,
  baseStore: FacetStore,
): Promise<Response> {
  const scopeDenied = requireScope(c, "read");
  if (scopeDenied !== null) {
    return scopeDenied;
  }
  const resolvedUser = resolveRequestUserId(c);
  if (!resolvedUser.ok) {
    return resolvedUser.response;
  }
  const id = c.req.param("id");
  if (id === undefined || id === "") {
    return c.json({ error: "Voice note not found" }, 404);
  }
  const audio = await baseStore.getVoiceNoteAudio(id, resolvedUser.userId);
  if (audio === null) {
    return c.json({ error: "Voice note not found" }, 404);
  }

  const total = audio.audioBytes.byteLength;
  const baseHeaders: Record<string, string> = {
    "Content-Type": audio.audioMimeType,
    "Accept-Ranges": "bytes",
    "Cache-Control": "private, no-store",
    "X-Content-Type-Options": "nosniff",
  };

  const rangeHeader = c.req.header("range");
  if (rangeHeader !== undefined && rangeHeader.trim() !== "") {
    const parsedRange = parseByteRange(rangeHeader, total);
    if (parsedRange === null) {
      return new Response(null, {
        status: 416,
        headers: {
          ...baseHeaders,
          "Content-Range": `bytes */${String(total)}`,
        },
      });
    }
    const chunk = audio.audioBytes.subarray(
      parsedRange.start,
      parsedRange.end + 1,
    );
    return new Response(chunk, {
      status: 206,
      headers: {
        ...baseHeaders,
        "Content-Range": `bytes ${String(parsedRange.start)}-${String(parsedRange.end)}/${String(total)}`,
        "Content-Length": String(chunk.byteLength),
      },
    });
  }

  return new Response(audio.audioBytes, {
    status: 200,
    headers: {
      ...baseHeaders,
      "Content-Length": String(total),
    },
  });
}

export function mountVoiceNoteRoutes(
  app: Hono,
  baseStore: FacetStore,
  processor?: VoiceNoteProcessor,
  isVoiceNotesEnabled?: () => Promise<boolean>,
): void {
  app.post("/api/v1/voice-notes", (c) =>
    handleUploadVoiceNote(c, baseStore, processor, isVoiceNotesEnabled),
  );

  app.get("/api/v1/voice-notes", async (c) => {
    const auth = authorizeRestRequest(c, baseStore, "read");
    if (!auth.ok) {
      return auth.response;
    }
    const rawQuery: Record<string, string> = {};
    for (const [key, value] of Object.entries(c.req.query())) {
      if (value !== "") {
        rawQuery[key] = value;
      }
    }
    const parsedQuery = VoiceNoteListQuerySchema.safeParse(rawQuery);
    if (!parsedQuery.success) {
      return c.json(
        {
          error: "Invalid query parameters",
          details: parsedQuery.error.issues,
        },
        400,
      );
    }
    const q = parsedQuery.data;
    const notes = await auth.store.listVoiceNotes({
      userId: auth.userId,
      q: q.q,
      status: q.status,
      tag: q.tag,
      includeArchived: q.include_archived === "true",
      includeDeleted: q.include_deleted === "true",
      limit: q.limit,
      offset: q.offset,
    });
    return c.json(notes);
  });

  app.get("/api/v1/voice-notes/:id/audio", (c) =>
    handleStreamVoiceNoteAudio(c, baseStore),
  );

  app.post("/api/v1/voice-notes/:id/reprocess", async (c) => {
    const auth = authorizeRestRequest(c, baseStore, "write");
    if (!auth.ok) {
      return auth.response;
    }
    if (isVoiceNotesEnabled !== undefined && !(await isVoiceNotesEnabled())) {
      return c.json({ error: "Voice notes are currently disabled" }, 503);
    }
    const id = c.req.param("id");
    const existing = await auth.store.getVoiceNote(id, auth.userId);
    if (existing === null || existing.is_deleted) {
      return c.json({ error: "Voice note not found" }, 404);
    }
    const updated = await auth.store.updateVoiceNote(id, auth.userId, {
      status: VoiceNoteStatus.Processing,
      errorMessage: null,
    });
    if (updated === null) {
      return c.json({ error: "Voice note not found" }, 404);
    }
    processor?.enqueue(id, auth.userId);
    return c.json(updated);
  });

  app.post(
    "/api/v1/voice-notes/:id/suggested-tasks/:suggestedId/promote",
    async (c) => {
      const auth = authorizeRestRequest(c, baseStore, "write");
      if (!auth.ok) {
        return auth.response;
      }
      try {
        const result = await auth.store.promoteVoiceNoteSuggestedTask(
          c.req.param("id"),
          c.req.param("suggestedId"),
          auth.userId,
        );
        return c.json({ task: result.task, voice_note: result.voiceNote });
      } catch (error: unknown) {
        return respondVoiceNoteError(c, error);
      }
    },
  );

  app.post(
    "/api/v1/voice-notes/:id/suggested-tasks/:suggestedId/dismiss",
    async (c) => {
      const auth = authorizeRestRequest(c, baseStore, "write");
      if (!auth.ok) {
        return auth.response;
      }
      try {
        const voiceNote = await auth.store.dismissVoiceNoteSuggestedTask(
          c.req.param("id"),
          c.req.param("suggestedId"),
          auth.userId,
        );
        return c.json(voiceNote);
      } catch (error: unknown) {
        return respondVoiceNoteError(c, error);
      }
    },
  );

  app.get("/api/v1/voice-notes/:id", async (c) => {
    const auth = authorizeRestRequest(c, baseStore, "read");
    if (!auth.ok) {
      return auth.response;
    }
    const includeDeleted = c.req.query("include_deleted") === "true";
    const note = await auth.store.getVoiceNote(c.req.param("id"), auth.userId);
    return note === null || (!includeDeleted && note.is_deleted)
      ? c.json({ error: "Voice note not found" }, 404)
      : c.json(note);
  });

  app.patch("/api/v1/voice-notes/:id", (c) =>
    handleUpdateVoiceNote(c, baseStore),
  );
  app.post("/api/v1/voice-notes/:id", (c) =>
    handleUpdateVoiceNote(c, baseStore),
  );
  app.put("/api/v1/voice-notes/:id", (c) =>
    handleUpdateVoiceNote(c, baseStore),
  );

  app.delete("/api/v1/voice-notes/:id", async (c) => {
    const auth = authorizeRestRequest(c, baseStore, "write");
    if (!auth.ok) {
      return auth.response;
    }
    const ok = await auth.store.deleteVoiceNote(c.req.param("id"), auth.userId);
    return ok
      ? c.body(null, 204)
      : c.json({ error: "Voice note not found" }, 404);
  });
}
