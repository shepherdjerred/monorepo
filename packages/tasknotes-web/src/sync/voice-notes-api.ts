import type {
  Task,
  VoiceNote,
  VoiceNoteUpdateArgs,
} from "@shepherdjerred/facet-protocol";
import { z } from "zod";
import {
  PromoteVoiceNoteResponseSchema,
  VoiceNoteResponseSchema,
} from "./sync-response.ts";
import { SyncHttpError, type SyncFetch } from "./sync.ts";

const LOCAL_PROXY_ORIGIN = "http://127.0.0.1:3000";
const ErrorPayloadSchema = z.object({ error: z.string().min(1) });

async function httpError(response: Response): Promise<SyncHttpError> {
  if (response.status === 401) return new SyncHttpError(401);
  try {
    const parsed = ErrorPayloadSchema.safeParse(await response.json());
    if (parsed.success)
      return new SyncHttpError(response.status, parsed.data.error);
  } catch {
    // Non-JSON error body; fall back to status message.
  }
  return new SyncHttpError(response.status);
}

export type VoiceNoteTransport = {
  signal?: AbortSignal | undefined;
  fetchImpl?: SyncFetch | undefined;
};

export type VoiceNoteUploadMetadata = {
  id?: string | undefined;
  title?: string | undefined;
  recorded_at?: string | undefined;
  duration_seconds?: number | undefined;
  source_device?: string | undefined;
};

export type VoiceNotePatch = Omit<VoiceNoteUpdateArgs, "id">;

function apiOrigin(origin: string): string {
  const trimmed = origin.trim().replace(/\/$/, "");
  return trimmed === "" || trimmed === LOCAL_PROXY_ORIGIN ? "" : trimmed;
}

function authHeaders(
  token: string,
  extra: Record<string, string> = {},
): Headers {
  const headers = new Headers(extra);
  if (token !== "") headers.set("authorization", `Bearer ${token}`);
  return headers;
}

function parseVoiceNote(payload: unknown): VoiceNote {
  const parsed = VoiceNoteResponseSchema.safeParse(payload);
  if (!parsed.success) {
    throw new Error("The server returned a voice note Facet could not read.");
  }
  return parsed.data;
}

function requestInit(
  init: RequestInit,
  signal: AbortSignal | undefined,
): RequestInit {
  return {
    cache: "no-store",
    redirect: "error",
    ...init,
    ...(signal === undefined ? {} : { signal }),
  };
}

function buildUploadFormData(
  file: File,
  metadata: VoiceNoteUploadMetadata,
): FormData {
  const formData = new FormData();
  formData.append("audio", file, file.name);
  if (metadata.id !== undefined) formData.append("id", metadata.id);
  if (metadata.title !== undefined) formData.append("title", metadata.title);
  if (metadata.recorded_at !== undefined) {
    formData.append("recorded_at", metadata.recorded_at);
  }
  if (metadata.duration_seconds !== undefined) {
    formData.append("duration_seconds", metadata.duration_seconds.toString());
  }
  formData.append("source_device", metadata.source_device ?? "web");
  return formData;
}

export function createVoiceNotesApi(transport: VoiceNoteTransport = {}) {
  const fetchFn = transport.fetchImpl ?? fetch;

  async function fetchAudioBlob(
    origin: string,
    token: string,
    id: string,
    signal?: AbortSignal,
  ): Promise<Blob> {
    const url = `${apiOrigin(origin)}/api/v1/voice-notes/${encodeURIComponent(id)}/audio`;
    const response = await fetchFn(
      url,
      requestInit(
        {
          method: "GET",
          headers: authHeaders(token, {
            accept: "audio/*, application/octet-stream",
          }),
        },
        signal ?? transport.signal,
      ),
    );
    if (!response.ok) throw await httpError(response);
    return await response.blob();
  }

  async function promoteSuggestedTask(
    origin: string,
    token: string,
    voiceNoteId: string,
    suggestedId: string,
  ): Promise<{ task: Task; voice_note: VoiceNote }> {
    const url = `${apiOrigin(origin)}/api/v1/voice-notes/${encodeURIComponent(voiceNoteId)}/suggested-tasks/${encodeURIComponent(suggestedId)}/promote`;
    const response = await fetchFn(
      url,
      requestInit(
        {
          method: "POST",
          headers: authHeaders(token, { accept: "application/json" }),
        },
        transport.signal,
      ),
    );
    if (!response.ok) throw await httpError(response);
    const payload: unknown = await response.json();
    const parsed = PromoteVoiceNoteResponseSchema.safeParse(payload);
    if (!parsed.success) {
      throw new Error(
        "The server returned a promotion response Facet could not read.",
      );
    }
    return parsed.data;
  }

  async function dismissSuggestedTask(
    origin: string,
    token: string,
    voiceNoteId: string,
    suggestedId: string,
  ): Promise<VoiceNote> {
    const url = `${apiOrigin(origin)}/api/v1/voice-notes/${encodeURIComponent(voiceNoteId)}/suggested-tasks/${encodeURIComponent(suggestedId)}/dismiss`;
    const response = await fetchFn(
      url,
      requestInit(
        {
          method: "POST",
          headers: authHeaders(token, { accept: "application/json" }),
        },
        transport.signal,
      ),
    );
    if (!response.ok) throw await httpError(response);
    return parseVoiceNote(await response.json());
  }

  async function reprocess(
    origin: string,
    token: string,
    id: string,
  ): Promise<VoiceNote> {
    const url = `${apiOrigin(origin)}/api/v1/voice-notes/${encodeURIComponent(id)}/reprocess`;
    const response = await fetchFn(
      url,
      requestInit(
        {
          method: "POST",
          headers: authHeaders(token, { accept: "application/json" }),
        },
        transport.signal,
      ),
    );
    if (!response.ok) throw await httpError(response);
    return parseVoiceNote(await response.json());
  }

  async function update(
    origin: string,
    token: string,
    id: string,
    patch: VoiceNotePatch,
  ): Promise<VoiceNote> {
    const url = `${apiOrigin(origin)}/api/v1/voice-notes/${encodeURIComponent(id)}`;
    const response = await fetchFn(
      url,
      requestInit(
        {
          method: "PATCH",
          headers: authHeaders(token, {
            accept: "application/json",
            "content-type": "application/json",
          }),
          body: JSON.stringify(patch),
        },
        transport.signal,
      ),
    );
    if (!response.ok) throw await httpError(response);
    return parseVoiceNote(await response.json());
  }

  async function remove(
    origin: string,
    token: string,
    id: string,
  ): Promise<void> {
    const url = `${apiOrigin(origin)}/api/v1/voice-notes/${encodeURIComponent(id)}`;
    const response = await fetchFn(
      url,
      requestInit(
        {
          method: "DELETE",
          headers: authHeaders(token, { accept: "application/json" }),
        },
        transport.signal,
      ),
    );
    if (!response.ok) throw await httpError(response);
  }

  async function uploadFile(
    origin: string,
    token: string,
    file: File,
    metadata: VoiceNoteUploadMetadata = {},
  ): Promise<VoiceNote> {
    const url = `${apiOrigin(origin)}/api/v1/voice-notes`;
    const response = await fetchFn(
      url,
      requestInit(
        {
          method: "POST",
          headers: authHeaders(token, { accept: "application/json" }),
          body: buildUploadFormData(file, metadata),
        },
        transport.signal,
      ),
    );
    if (!response.ok) throw await httpError(response);
    return parseVoiceNote(await response.json());
  }

  return {
    fetchAudioBlob,
    promoteSuggestedTask,
    dismissSuggestedTask,
    reprocess,
    update,
    remove,
    uploadFile,
  };
}
