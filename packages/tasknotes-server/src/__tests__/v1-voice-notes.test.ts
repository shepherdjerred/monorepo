import { afterEach, describe, expect, test, vi } from "vitest";
import { z } from "zod";
import { createFacetApp } from "../app.ts";
import {
  LlmRuntimeVoiceNoteAnalyzer,
  OpenAiAudioTranscriber,
} from "../infrastructure/voice-note-ai.ts";
import { registry } from "../metrics.ts";
import { Priority, VoiceNoteStatus } from "../protocol/generated.ts";
import { InMemoryFacetStore } from "../v1/stores/in-memory-store.ts";
import {
  type VoiceNoteAnalyzer,
  VoiceNoteProcessor,
  type VoiceNoteTranscriber,
} from "../v1/voice-notes/processor.ts";
import {
  bearerHeaders,
  McpRpcResponseSchema,
  reqJson,
} from "./test-http-helpers.ts";

const ADMIN_TOKEN = "voice-notes-secret";

const SuggestedTaskSchema = z.object({
  id: z.string(),
  title: z.string(),
  description: z.string(),
  suggested_project_name: z.string().optional(),
  suggested_due_date: z.string().optional(),
  suggested_priority: z.string().optional(),
  created_task_id: z.string().optional(),
  dismissed: z.boolean(),
});

const VoiceNoteSchema = z.object({
  id: z.string(),
  user_id: z.string(),
  title: z.string(),
  summary: z.string(),
  transcript: z.string(),
  raw_transcript: z.string(),
  status: z.enum(["Pending", "Processing", "Ready", "Failed"]),
  error_message: z.string().optional(),
  duration_seconds: z.number(),
  audio_mime_type: z.string(),
  audio_byte_size: z.number(),
  source_device: z.string(),
  tags: z.array(z.string()),
  suggested_tasks: z.array(SuggestedTaskSchema),
  recorded_at: z.string(),
  processed_at: z.string().optional(),
  is_archived: z.boolean(),
  is_deleted: z.boolean(),
  created_at: z.string(),
  updated_at: z.string(),
});

const TaskSchema = z.object({
  id: z.string(),
  project_id: z.string(),
  title: z.string(),
  description: z.string(),
  priority: z.string(),
  due_date: z.string().optional(),
});

const PromoteResponseSchema = z.object({
  task: TaskSchema,
  voice_note: VoiceNoteSchema,
});

function authOnlyHeaders(token = ADMIN_TOKEN): Record<string, string> {
  return { Authorization: `Bearer ${token}` };
}

function buildAudioForm(options?: {
  bytes?: Uint8Array<ArrayBuffer>;
  mime?: string;
  fileName?: string;
  id?: string;
  recordedAt?: string;
  durationSeconds?: string;
  sourceDevice?: string;
}): FormData {
  const bytes =
    options?.bytes ?? new Uint8Array([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
  const mime = options?.mime ?? "audio/mp4";
  const file = new File([bytes], options?.fileName ?? "note.m4a", {
    type: mime,
  });
  const form = new FormData();
  form.append("audio", file);
  if (options?.id !== undefined) {
    form.append("id", options.id);
  }
  if (options?.recordedAt !== undefined) {
    form.append("recorded_at", options.recordedAt);
  }
  if (options?.durationSeconds !== undefined) {
    form.append("duration_seconds", options.durationSeconds);
  }
  if (options?.sourceDevice !== undefined) {
    form.append("source_device", options.sourceDevice);
  }
  return form;
}

function makeFakeAi(): {
  transcriber: VoiceNoteTranscriber;
  analyzer: VoiceNoteAnalyzer;
} {
  return {
    transcriber: {
      transcribe: () =>
        Promise.resolve({
          rawTranscript:
            "uh remember to buy coffee filters for home tomorrow and email Alice about Q4 budget",
        }),
    },
    analyzer: {
      analyze: () =>
        Promise.resolve({
          title: "Coffee Filters and Q4 Budget",
          summary: "Pick up coffee filters tomorrow and follow up with Alice.",
          transcript:
            "Remember to buy coffee filters for home tomorrow and email Alice about the Q4 budget.",
          tags: ["Errands", "Finance"],
          suggestedTasks: [
            {
              title: "Buy coffee filters",
              description: "Needed for the kitchen brewer",
              suggested_project_name: "home",
              suggested_due_date: "2026-12-08",
              suggested_priority: Priority.P2,
            },
            {
              title: "Email Alice about Q4 budget",
              description: "Send updated forecast",
              suggested_project_name: "NonExistentProject",
              suggested_priority: Priority.P1,
            },
          ],
        }),
    },
  };
}

describe("Voice Notes Upload & Audio Range Streaming", () => {
  test("validates uploads, handles idempotent retries, and streams audio with 206 Range support", async () => {
    const store = new InMemoryFacetStore();
    const { transcriber, analyzer } = makeFakeAi();
    const processor = new VoiceNoteProcessor({ store, transcriber, analyzer });
    const app = createFacetApp({
      store,
      voiceNoteProcessor: processor,
      getAuthToken: () => ADMIN_TOKEN,
    });

    // Missing audio
    const emptyForm = new FormData();
    const missingAudioRes = await app.request("/api/v1/voice-notes", {
      method: "POST",
      headers: authOnlyHeaders(),
      body: emptyForm,
    });
    expect(missingAudioRes.status).toBe(400);

    // Unsupported MIME type
    const badMimeRes = await app.request("/api/v1/voice-notes", {
      method: "POST",
      headers: authOnlyHeaders(),
      body: buildAudioForm({ mime: "text/plain", fileName: "not-audio.txt" }),
    });
    expect(badMimeRes.status).toBe(400);

    // Empty audio file
    const emptyFileRes = await app.request("/api/v1/voice-notes", {
      method: "POST",
      headers: authOnlyHeaders(),
      body: buildAudioForm({ bytes: new Uint8Array([]) }),
    });
    expect(emptyFileRes.status).toBe(400);

    // Invalid UUID
    const badIdRes = await app.request("/api/v1/voice-notes", {
      method: "POST",
      headers: authOnlyHeaders(),
      body: buildAudioForm({ id: "not-a-uuid" }),
    });
    expect(badIdRes.status).toBe(400);

    // Valid upload with codec parameter in MIME + explicit id
    const noteId = crypto.randomUUID();
    const audioPayload = new Uint8Array([10, 20, 30, 40, 50, 60, 70, 80]);
    const uploadRes = await app.request("/api/v1/voice-notes", {
      method: "POST",
      headers: authOnlyHeaders(),
      body: buildAudioForm({
        id: noteId,
        bytes: audioPayload,
        mime: "audio/webm;codecs=opus",
        fileName: "note.webm",
        recordedAt: "2026-12-07T18:00:00.000Z",
        durationSeconds: "12.5",
        sourceDevice: "iphone-16",
      }),
    });
    expect(uploadRes.status).toBe(201);
    const created = VoiceNoteSchema.parse(await uploadRes.json());
    expect(created.id).toBe(noteId);
    expect(created.status).toBe(VoiceNoteStatus.Processing);
    expect(created.audio_mime_type).toBe("audio/webm");
    expect(created.audio_byte_size).toBe(8);
    expect(created.duration_seconds).toBe(12.5);
    expect(created.source_device).toBe("iphone-16");

    await processor.drain();

    // Idempotent retry with same ID returns 200 and does not duplicate
    const retryRes = await app.request("/api/v1/voice-notes", {
      method: "POST",
      headers: authOnlyHeaders(),
      body: buildAudioForm({ id: noteId, bytes: audioPayload }),
    });
    expect(retryRes.status).toBe(200);
    const retried = VoiceNoteSchema.parse(await retryRes.json());
    expect(retried.id).toBe(noteId);
    expect(retried.status).toBe(VoiceNoteStatus.Ready);

    // Full audio stream (200)
    const fullAudioRes = await app.request(
      `/api/v1/voice-notes/${noteId}/audio`,
      { headers: authOnlyHeaders() },
    );
    expect(fullAudioRes.status).toBe(200);
    expect(fullAudioRes.headers.get("content-type")).toBe("audio/webm");
    expect(fullAudioRes.headers.get("accept-ranges")).toBe("bytes");
    expect(fullAudioRes.headers.get("cache-control")).toBe("private, no-store");
    expect(fullAudioRes.headers.get("x-content-type-options")).toBe("nosniff");
    expect(new Uint8Array(await fullAudioRes.arrayBuffer())).toEqual(
      audioPayload,
    );

    // Partial content Range request (206)
    const rangeRes = await app.request(`/api/v1/voice-notes/${noteId}/audio`, {
      headers: { ...authOnlyHeaders(), Range: "bytes=2-5" },
    });
    expect(rangeRes.status).toBe(206);
    expect(rangeRes.headers.get("content-range")).toBe("bytes 2-5/8");
    expect(rangeRes.headers.get("content-length")).toBe("4");
    expect(new Uint8Array(await rangeRes.arrayBuffer())).toEqual(
      new Uint8Array([30, 40, 50, 60]),
    );

    // Suffix range (-3)
    const suffixRes = await app.request(`/api/v1/voice-notes/${noteId}/audio`, {
      headers: { ...authOnlyHeaders(), Range: "bytes=-3" },
    });
    expect(suffixRes.status).toBe(206);
    expect(suffixRes.headers.get("content-range")).toBe("bytes 5-7/8");
    expect(new Uint8Array(await suffixRes.arrayBuffer())).toEqual(
      new Uint8Array([60, 70, 80]),
    );

    // Out-of-bounds range -> 416
    const badRangeRes = await app.request(
      `/api/v1/voice-notes/${noteId}/audio`,
      {
        headers: { ...authOnlyHeaders(), Range: "bytes=99-120" },
      },
    );
    expect(badRangeRes.status).toBe(416);
    expect(badRangeRes.headers.get("content-range")).toBe("bytes */8");
  });
});

describe("Voice Notes Async Processing & Recovery", () => {
  test("fails loudly when no provider or gateway credentials are configured and succeeds after reprocess", async () => {
    const store = new InMemoryFacetStore();
    let shouldFail = true;
    const { transcriber: okTranscriber, analyzer: okAnalyzer } = makeFakeAi();
    const missingKeyTranscriber = new OpenAiAudioTranscriber({
      credentials: {},
    });
    const missingKeyAnalyzer = new LlmRuntimeVoiceNoteAnalyzer({
      credentials: {},
    });

    await expect(
      missingKeyAnalyzer.analyze({
        rawTranscript: "hello",
        recordedAt: "2026-12-07T00:00:00Z",
        projectNames: ["Inbox"],
        voiceNoteId: "vn-1",
      }),
    ).rejects.toThrow("LLM_GATEWAY_API_KEY");

    const processor = new VoiceNoteProcessor({
      store,
      transcriber: {
        transcribe: (input) =>
          shouldFail
            ? missingKeyTranscriber.transcribe(input)
            : okTranscriber.transcribe(input),
      },
      analyzer: okAnalyzer,
    });
    const app = createFacetApp({
      store,
      voiceNoteProcessor: processor,
      getAuthToken: () => ADMIN_TOKEN,
    });

    const uploadRes = await app.request("/api/v1/voice-notes", {
      method: "POST",
      headers: authOnlyHeaders(),
      body: buildAudioForm(),
    });
    expect(uploadRes.status).toBe(201);
    const created = VoiceNoteSchema.parse(await uploadRes.json());
    await processor.drain();

    const failed = await reqJson(
      app,
      `/api/v1/voice-notes/${created.id}`,
      VoiceNoteSchema,
      { headers: bearerHeaders(ADMIN_TOKEN) },
    );
    expect(failed.status).toBe(VoiceNoteStatus.Failed);
    expect(failed.error_message).toContain("LLM_GATEWAY_API_KEY");
    expect(failed.transcript).toBe("");
    expect(failed.raw_transcript).toBe("");

    // Fix key and reprocess
    shouldFail = false;
    const reprocessRes = await app.request(
      `/api/v1/voice-notes/${created.id}/reprocess`,
      {
        method: "POST",
        headers: bearerHeaders(ADMIN_TOKEN),
      },
    );
    expect(reprocessRes.status).toBe(200);
    await processor.drain();

    const ready = await reqJson(
      app,
      `/api/v1/voice-notes/${created.id}`,
      VoiceNoteSchema,
      { headers: bearerHeaders(ADMIN_TOKEN) },
    );
    expect(ready.status).toBe(VoiceNoteStatus.Ready);
    expect(ready.error_message).toBeUndefined();
    expect(ready.title).toBe("Coffee Filters and Q4 Budget");
    expect(ready.tags).toEqual(["errands", "finance"]);
    expect(ready.processed_at).toBeDefined();

    const metricsText = await registry.metrics();
    expect(metricsText).toContain("tasknotes_voice_notes_processed_total");
  });
});

describe("Voice Notes Suggested Task Promotion & Workspace Counts", () => {
  test("promotes suggested tasks atomically with project matching, Inbox fallback, idempotency, and dismiss", async () => {
    const store = new InMemoryFacetStore();
    const { transcriber, analyzer } = makeFakeAi();
    const processor = new VoiceNoteProcessor({ store, transcriber, analyzer });
    const app = createFacetApp({
      store,
      voiceNoteProcessor: processor,
      getAuthToken: () => ADMIN_TOKEN,
    });

    // Create a "Home" project (case-insensitive match for suggested_project_name: "home")
    const homeProject = await reqJson(
      app,
      "/api/v1/projects",
      z.object({ id: z.string(), name: z.string() }),
      {
        method: "POST",
        headers: bearerHeaders(ADMIN_TOKEN),
        body: JSON.stringify({ name: "Home" }),
      },
    );

    const uploadRes = await app.request("/api/v1/voice-notes", {
      method: "POST",
      headers: authOnlyHeaders(),
      body: buildAudioForm(),
    });
    const uploaded = VoiceNoteSchema.parse(await uploadRes.json());
    await processor.drain();

    const ready = await reqJson(
      app,
      `/api/v1/voice-notes/${uploaded.id}`,
      VoiceNoteSchema,
      { headers: bearerHeaders(ADMIN_TOKEN) },
    );
    expect(ready.suggested_tasks).toHaveLength(2);
    const firstSuggestion = ready.suggested_tasks[0];
    const secondSuggestion = ready.suggested_tasks[1];
    if (firstSuggestion === undefined || secondSuggestion === undefined) {
      throw new Error("Expected 2 suggested tasks");
    }

    // Workspace snapshot reports voice_note_counts before promotion
    const wsBefore = await reqJson(
      app,
      "/api/v1/workspace",
      z.object({
        voice_note_counts: z.object({
          total: z.number(),
          processing: z.number(),
          unreviewed_suggestions: z.number(),
        }),
      }),
      { headers: bearerHeaders(ADMIN_TOKEN) },
    );
    expect(wsBefore.voice_note_counts).toEqual({
      total: 1,
      processing: 0,
      unreviewed_suggestions: 2,
    });

    // Promote first suggestion -> matches Home project
    const promoted1 = await reqJson(
      app,
      `/api/v1/voice-notes/${uploaded.id}/suggested-tasks/${firstSuggestion.id}/promote`,
      PromoteResponseSchema,
      { method: "POST", headers: bearerHeaders(ADMIN_TOKEN) },
    );
    expect(promoted1.task.project_id).toBe(homeProject.id);
    expect(promoted1.task.title).toBe("Buy coffee filters");
    expect(promoted1.task.priority).toBe("P2");
    expect(promoted1.task.due_date).toBe("2026-12-08");
    expect(promoted1.voice_note.suggested_tasks[0]?.created_task_id).toBe(
      promoted1.task.id,
    );

    // Re-promoting is idempotent (returns same task ID)
    const promoted1Again = await reqJson(
      app,
      `/api/v1/voice-notes/${uploaded.id}/suggested-tasks/${firstSuggestion.id}/promote`,
      PromoteResponseSchema,
      { method: "POST", headers: bearerHeaders(ADMIN_TOKEN) },
    );
    expect(promoted1Again.task.id).toBe(promoted1.task.id);

    // Promote second suggestion -> unknown project falls back to Inbox
    const promoted2 = await reqJson(
      app,
      `/api/v1/voice-notes/${uploaded.id}/suggested-tasks/${secondSuggestion.id}/promote`,
      PromoteResponseSchema,
      { method: "POST", headers: bearerHeaders(ADMIN_TOKEN) },
    );
    const projects = await reqJson(
      app,
      "/api/v1/projects",
      z.array(z.object({ id: z.string(), is_inbox: z.boolean() })),
      { headers: bearerHeaders(ADMIN_TOKEN) },
    );
    const inbox = projects.find((p) => p.is_inbox);
    expect(inbox).toBeDefined();
    expect(promoted2.task.project_id).toBe(inbox?.id);

    // Dismissing marks dismissed: true
    const dismissed = await reqJson(
      app,
      `/api/v1/voice-notes/${uploaded.id}/suggested-tasks/${secondSuggestion.id}/dismiss`,
      VoiceNoteSchema,
      { method: "POST", headers: bearerHeaders(ADMIN_TOKEN) },
    );
    expect(dismissed.suggested_tasks[1]?.dismissed).toBe(true);
  });
});

async function setupProcessedVoiceNoteFixture() {
  const store = new InMemoryFacetStore();
  const { transcriber, analyzer } = makeFakeAi();
  const processor = new VoiceNoteProcessor({ store, transcriber, analyzer });
  const app = createFacetApp({
    store,
    voiceNoteProcessor: processor,
    getAuthToken: () => ADMIN_TOKEN,
  });

  const uploadRes = await app.request("/api/v1/voice-notes", {
    method: "POST",
    headers: authOnlyHeaders(),
    body: buildAudioForm(),
  });
  const uploaded = VoiceNoteSchema.parse(await uploadRes.json());
  await processor.drain();
  return { store, processor, app, uploaded };
}

describe("Voice Notes Sync & Filtering", () => {
  test("syncs voice notes with incremental deltas, VoiceNoteUpdate, VoiceNoteDelete tombstones, and filtering", async () => {
    const { app, uploaded } = await setupProcessedVoiceNoteFixture();

    // Full sync includes voice_notes
    const SyncResSchema = z.object({
      sync_token: z.string(),
      full_sync: z.boolean(),
      sync_status: z.record(z.string(), z.string()),
      voice_notes: z.array(VoiceNoteSchema),
    });

    const fullSync = await reqJson(app, "/api/v1/sync", SyncResSchema, {
      method: "POST",
      headers: bearerHeaders(ADMIN_TOKEN),
      body: JSON.stringify({ resource_types: ["voice_notes"], commands: [] }),
    });
    expect(fullSync.full_sync).toBe(true);
    expect(fullSync.voice_notes).toHaveLength(1);
    expect(fullSync.voice_notes[0]?.id).toBe(uploaded.id);

    // Update via sync command
    const afterUpdate = await reqJson(app, "/api/v1/sync", SyncResSchema, {
      method: "POST",
      headers: bearerHeaders(ADMIN_TOKEN),
      body: JSON.stringify({
        sync_token: fullSync.sync_token,
        commands: [
          {
            uuid: "vn-update-1",
            command: {
              type: "VoiceNoteUpdate",
              args: {
                id: uploaded.id,
                title: "Edited Title",
                tags: ["edited"],
                is_archived: true,
              },
            },
          },
        ],
      }),
    });
    expect(afterUpdate.sync_status["vn-update-1"]).toBe("ok");
    expect(afterUpdate.voice_notes).toHaveLength(1);
    expect(afterUpdate.voice_notes[0]?.title).toBe("Edited Title");
    expect(afterUpdate.voice_notes[0]?.is_archived).toBe(true);

    // Default list hides archived, include_archived=true returns it
    const activeList = await reqJson(
      app,
      "/api/v1/voice-notes",
      z.array(VoiceNoteSchema),
      { headers: bearerHeaders(ADMIN_TOKEN) },
    );
    expect(activeList).toHaveLength(0);

    const archivedList = await reqJson(
      app,
      "/api/v1/voice-notes?include_archived=true&tag=edited&q=Edited",
      z.array(VoiceNoteSchema),
      { headers: bearerHeaders(ADMIN_TOKEN) },
    );
    expect(archivedList).toHaveLength(1);

    // Delete via sync command -> tombstone appears in incremental sync, omitted from full sync
    const afterDelete = await reqJson(app, "/api/v1/sync", SyncResSchema, {
      method: "POST",
      headers: bearerHeaders(ADMIN_TOKEN),
      body: JSON.stringify({
        sync_token: afterUpdate.sync_token,
        commands: [
          {
            uuid: "vn-delete-1",
            command: {
              type: "VoiceNoteDelete",
              args: { id: uploaded.id },
            },
          },
        ],
      }),
    });
    expect(afterDelete.sync_status["vn-delete-1"]).toBe("ok");
    expect(afterDelete.voice_notes).toHaveLength(1);
    expect(afterDelete.voice_notes[0]?.is_deleted).toBe(true);

    const nextFullSync = await reqJson(app, "/api/v1/sync", SyncResSchema, {
      method: "POST",
      headers: bearerHeaders(ADMIN_TOKEN),
      body: JSON.stringify({ commands: [] }),
    });
    expect(nextFullSync.voice_notes).toHaveLength(0);
  });
});

describe("Voice Notes MCP Tools & OpenAPI", () => {
  test("exposes all 6 voice note MCP tools and OpenAPI paths", async () => {
    const { processor, app, uploaded } = await setupProcessedVoiceNoteFixture();

    // OpenAPI includes voice note paths
    const openApi = await reqJson(
      app,
      "/api/v1/openapi.json",
      z.object({ paths: z.record(z.string(), z.unknown()) }),
      { headers: bearerHeaders(ADMIN_TOKEN) },
    );
    expect(openApi.paths["/api/v1/voice-notes"]).toBeDefined();
    expect(openApi.paths["/api/v1/voice-notes/{id}/audio"]).toBeDefined();
    expect(
      openApi.paths[
        "/api/v1/voice-notes/{id}/suggested-tasks/{suggestedId}/promote"
      ],
    ).toBeDefined();

    // MCP tools/list includes all 6 tools
    const listTools = await reqJson(app, "/api/v1/mcp", McpRpcResponseSchema, {
      method: "POST",
      headers: bearerHeaders(ADMIN_TOKEN),
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    });
    const toolNames = z
      .array(z.object({ name: z.string() }))
      .parse(listTools.result?.["tools"])
      .map((t) => t.name);
    for (const expected of [
      "facet_list_voice_notes",
      "facet_get_voice_note",
      "facet_update_voice_note",
      "facet_promote_voice_note_task",
      "facet_delete_voice_note",
      "facet_reprocess_voice_note",
    ]) {
      expect(toolNames).toContain(expected);
    }

    // 1. facet_list_voice_notes
    const listRpc = await reqJson(app, "/api/v1/mcp", McpRpcResponseSchema, {
      method: "POST",
      headers: bearerHeaders(ADMIN_TOKEN),
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 2,
        method: "tools/call",
        params: {
          name: "facet_list_voice_notes",
          arguments: { q: "coffee" },
        },
      }),
    });
    expect(listRpc.result?.["isError"]).toBe(false);

    // 2. facet_get_voice_note
    const getRpc = await reqJson(app, "/api/v1/mcp", McpRpcResponseSchema, {
      method: "POST",
      headers: bearerHeaders(ADMIN_TOKEN),
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 3,
        method: "tools/call",
        params: {
          name: "facet_get_voice_note",
          arguments: { id: uploaded.id },
        },
      }),
    });
    const gotNote = VoiceNoteSchema.parse(getRpc.result?.["structuredContent"]);
    const suggestedId = gotNote.suggested_tasks[0]?.id;
    if (suggestedId === undefined) {
      throw new Error("Expected suggested task");
    }

    // 3. facet_update_voice_note
    const updateRpc = await reqJson(app, "/api/v1/mcp", McpRpcResponseSchema, {
      method: "POST",
      headers: bearerHeaders(ADMIN_TOKEN),
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 4,
        method: "tools/call",
        params: {
          name: "facet_update_voice_note",
          arguments: { id: uploaded.id, title: "MCP Updated Title" },
        },
      }),
    });
    expect(
      VoiceNoteSchema.parse(updateRpc.result?.["structuredContent"]).title,
    ).toBe("MCP Updated Title");

    // 4. facet_promote_voice_note_task
    const promoteRpc = await reqJson(app, "/api/v1/mcp", McpRpcResponseSchema, {
      method: "POST",
      headers: bearerHeaders(ADMIN_TOKEN),
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 5,
        method: "tools/call",
        params: {
          name: "facet_promote_voice_note_task",
          arguments: {
            voice_note_id: uploaded.id,
            suggested_task_id: suggestedId,
          },
        },
      }),
    });
    const promoted = PromoteResponseSchema.parse(
      promoteRpc.result?.["structuredContent"],
    );
    expect(promoted.task.title).toBe("Buy coffee filters");

    // 5. facet_reprocess_voice_note
    const reprocessRpc = await reqJson(
      app,
      "/api/v1/mcp",
      McpRpcResponseSchema,
      {
        method: "POST",
        headers: bearerHeaders(ADMIN_TOKEN),
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 6,
          method: "tools/call",
          params: {
            name: "facet_reprocess_voice_note",
            arguments: { id: uploaded.id },
          },
        }),
      },
    );
    expect(reprocessRpc.result?.["isError"]).toBe(false);
    await processor.drain();

    // 6. facet_delete_voice_note
    const deleteRpc = await reqJson(app, "/api/v1/mcp", McpRpcResponseSchema, {
      method: "POST",
      headers: bearerHeaders(ADMIN_TOKEN),
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 7,
        method: "tools/call",
        params: {
          name: "facet_delete_voice_note",
          arguments: { id: uploaded.id },
        },
      }),
    });
    expect(deleteRpc.result?.["structuredContent"]).toEqual({
      deleted: true,
      id: uploaded.id,
    });
  });
});

describe("Voice Notes Boot Recovery & Concurrency", () => {
  test("recovers pending voice notes on boot with bounded concurrency and deduplication", async () => {
    const store = new InMemoryFacetStore();
    await store.getOrCreateUser("user-1");

    const audioBytes = new Uint8Array([1, 2, 3, 4]);
    const ids: string[] = [];
    for (let i = 0; i < 4; i += 1) {
      const { voiceNote } = await store.createVoiceNote({
        userId: "user-1",
        status: VoiceNoteStatus.Pending,
        audioMimeType: "audio/mp4",
        audioByteSize: audioBytes.byteLength,
        audioBytes,
      });
      ids.push(voiceNote.id);
    }

    let active = 0;
    let maxActive = 0;
    const processedIds: string[] = [];
    const { analyzer } = makeFakeAi();

    const processor = new VoiceNoteProcessor({
      store,
      concurrency: 2,
      transcriber: {
        transcribe: async (input) => {
          active += 1;
          maxActive = Math.max(maxActive, active);
          await Promise.resolve();
          await Promise.resolve();
          processedIds.push(input.voiceNoteId);
          active -= 1;
          return { rawTranscript: "test note" };
        },
      },
      analyzer,
    });

    const recovered = await processor.recoverPending();
    expect(recovered).toBe(4);
    // Duplicate enqueue while in-flight/queued must be ignored
    const firstId = ids[0];
    if (firstId !== undefined) {
      processor.enqueue(firstId, "user-1");
    }
    await processor.drain();

    expect(maxActive).toBeLessThanOrEqual(2);
    expect(processedIds).toHaveLength(4);
    for (const id of ids) {
      const note = await store.getVoiceNote(id, "user-1");
      expect(note?.status).toBe(VoiceNoteStatus.Ready);
    }
  });

  test("rejects voice note upload and reprocess with 503 when voiceNotesEnabled flag is false", async () => {
    const store = new InMemoryFacetStore();
    const { transcriber, analyzer } = makeFakeAi();
    const processor = new VoiceNoteProcessor({ store, transcriber, analyzer });
    const app = createFacetApp({
      store,
      voiceNoteProcessor: processor,
      isVoiceNotesEnabled: () => Promise.resolve(false),
      getAuthToken: () => ADMIN_TOKEN,
    });

    const form = new FormData();
    form.set(
      "audio",
      new File([new Uint8Array([1, 2, 3])], "note.m4a", { type: "audio/mp4" }),
    );
    const uploadRes = await app.request("/api/v1/voice-notes", {
      method: "POST",
      headers: { Authorization: `Bearer ${ADMIN_TOKEN}` },
      body: form,
    });
    expect(uploadRes.status).toBe(503);

    const reprocessRes = await app.request(
      "/api/v1/voice-notes/vn-1/reprocess",
      {
        method: "POST",
        headers: { Authorization: `Bearer ${ADMIN_TOKEN}` },
      },
    );
    expect(reprocessRes.status).toBe(503);
  });
});

describe("Voice note provider routing", () => {
  const gatewayCredentials = {
    gateway: {
      url: "http://llm-gateway.test:7480",
      apiKey: "tasknotes-virtual-key",
      caller: "tasknotes",
    },
  };

  afterEach(() => {
    vi.restoreAllMocks();
  });

  test("transcription goes through the gateway with its virtual key", async () => {
    const calls: { url: string; headers: Headers }[] = [];
    const transcriber = new OpenAiAudioTranscriber({
      credentials: gatewayCredentials,
      fetchFn: async (input, init) => {
        calls.push({
          url: input instanceof Request ? input.url : String(input),
          headers: new Headers(init?.headers),
        });
        return Response.json({ text: "buy milk" });
      },
    });

    const result = await transcriber.transcribe({
      audioBytes: new Uint8Array([1, 2, 3]),
      audioMimeType: "audio/mp4",
      voiceNoteId: "vn-gateway",
    });

    expect(result.rawTranscript).toBe("buy milk");
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe(
      "http://llm-gateway.test:7480/openai/v1/audio/transcriptions",
    );
    expect(calls[0]?.headers.get("authorization")).toBe(
      "Bearer tasknotes-virtual-key",
    );
    expect(calls[0]?.headers.get("x-llm-caller")).toBe("tasknotes");
  });

  test("analysis goes through the gateway with its virtual key", async () => {
    const urls: string[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      urls.push(input instanceof Request ? input.url : String(input));
      return Response.json(
        { error: { message: "fixture stop" } },
        { status: 400 },
      );
    });
    const analyzer = new LlmRuntimeVoiceNoteAnalyzer({
      credentials: gatewayCredentials,
    });

    await expect(
      analyzer.analyze({
        rawTranscript: "buy milk",
        recordedAt: "2026-12-07T00:00:00Z",
        projectNames: ["Inbox"],
        voiceNoteId: "vn-gateway",
      }),
    ).rejects.toThrow();

    expect(urls.length).toBeGreaterThan(0);
    for (const url of urls) {
      expect(url.startsWith("http://llm-gateway.test:7480/openai/v1/")).toBe(
        true,
      );
    }
  });
});
