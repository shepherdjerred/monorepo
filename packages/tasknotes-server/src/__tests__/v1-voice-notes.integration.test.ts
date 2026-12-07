import path from "node:path";
import { psqlMaintenanceCommandsAsync } from "@shepherdjerred/test-postgres";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { z } from "zod";
import type { PrismaClient } from "#generated/prisma/client.ts";
import { createFacetApp } from "../app.ts";
import { Priority, VoiceNoteStatus } from "../protocol/generated.ts";
import { PrismaFacetStore } from "../v1/stores/prisma-store.ts";
import { VoiceNoteProcessor } from "../v1/voice-notes/processor.ts";
import { provisionMigratedTestPrisma } from "./test-pg-helpers.ts";

const packageRoot = path.resolve(import.meta.dir, "../..");
const dbSuffix = crypto.randomUUID().replaceAll("-", "");
const dbName = `tasknotes_vn_${dbSuffix}`;
const ADMIN_TOKEN = "pg-voice-notes-secret";

const VoiceNoteSchema = z.object({
  id: z.uuid(),
  title: z.string(),
  summary: z.string(),
  transcript: z.string(),
  raw_transcript: z.string(),
  status: z.enum(["Pending", "Processing", "Ready", "Failed"]),
  audio_mime_type: z.string(),
  audio_byte_size: z.number(),
  tags: z.array(z.string()),
  suggested_tasks: z.array(
    z.object({
      id: z.string(),
      title: z.string(),
      created_task_id: z.string().optional(),
      dismissed: z.boolean(),
    }),
  ),
  is_archived: z.boolean(),
  is_deleted: z.boolean(),
});

let superUrl = "";
let prisma: PrismaClient | undefined;
let store: PrismaFacetStore;
let processor: VoiceNoteProcessor;
let app: ReturnType<typeof createFacetApp>;

function jsonHeaders(): Record<string, string> {
  return {
    Authorization: `Bearer ${ADMIN_TOKEN}`,
    "Content-Type": "application/json",
  };
}

beforeAll(async () => {
  const provisioned = await provisionMigratedTestPrisma(dbName, packageRoot);
  superUrl = provisioned.superUrl;
  prisma = provisioned.prisma;
  store = new PrismaFacetStore(prisma);
  processor = new VoiceNoteProcessor({
    store,
    transcriber: {
      transcribe: () =>
        Promise.resolve({
          rawTranscript: "Schedule car inspection for Work next Friday",
        }),
    },
    analyzer: {
      analyze: () =>
        Promise.resolve({
          title: "Car Inspection Reminder",
          summary: "Schedule car inspection for next Friday.",
          transcript: "Schedule car inspection for Work next Friday.",
          tags: ["auto", "errands"],
          suggestedTasks: [
            {
              title: "Schedule car inspection",
              description: "Book morning slot",
              suggested_project_name: "work",
              suggested_due_date: "2026-12-11",
              suggested_priority: Priority.P2,
            },
          ],
        }),
    },
  });
  app = createFacetApp({
    store,
    voiceNoteProcessor: processor,
    getAuthToken: () => ADMIN_TOKEN,
  });
});

afterAll(async () => {
  if (prisma !== undefined) {
    await prisma.$disconnect();
  }
  if (superUrl !== "") {
    await psqlMaintenanceCommandsAsync(
      [`DROP DATABASE IF EXISTS "${dbName}" WITH (FORCE)`],
      { adminUrl: superUrl },
    );
  }
});

describe("PostgreSQL PrismaFacetStore Voice Notes", () => {
  test("persists audio bytes, streams ranges, runs atomic promotion, records mutations, and syncs deltas/tombstones", async () => {
    // Create Work project
    const projRes = await app.request("/api/v1/projects", {
      method: "POST",
      headers: jsonHeaders(),
      body: JSON.stringify({ name: "Work" }),
    });
    const workProject = z.object({ id: z.uuid() }).parse(await projRes.json());

    // Upload voice note
    const noteId = crypto.randomUUID();
    const audioBytes = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    const form = new FormData();
    form.append("id", noteId);
    form.append(
      "audio",
      new File([audioBytes], "memo.m4a", { type: "audio/mp4" }),
    );
    form.append("duration_seconds", "8.25");
    form.append("source_device", "macbook-pro");

    const uploadRes = await app.request("/api/v1/voice-notes", {
      method: "POST",
      headers: { Authorization: `Bearer ${ADMIN_TOKEN}` },
      body: form,
    });
    expect(uploadRes.status).toBe(201);
    const created = VoiceNoteSchema.parse(await uploadRes.json());
    expect(created.id).toBe(noteId);
    await processor.drain();

    // Idempotent duplicate returns 200
    const dupForm = new FormData();
    dupForm.append("id", noteId);
    dupForm.append(
      "audio",
      new File([audioBytes], "memo.m4a", { type: "audio/mp4" }),
    );
    const dupRes = await app.request("/api/v1/voice-notes", {
      method: "POST",
      headers: { Authorization: `Bearer ${ADMIN_TOKEN}` },
      body: dupForm,
    });
    expect(dupRes.status).toBe(200);

    // Verify ready state and no audioBytes leaked onto DTO
    const getRes = await app.request(`/api/v1/voice-notes/${noteId}`, {
      headers: jsonHeaders(),
    });
    const rawNote = z
      .record(z.string(), z.unknown())
      .parse(await getRes.json());
    expect(rawNote["audioBytes"]).toBeUndefined();
    expect(rawNote["audio_bytes"]).toBeUndefined();
    const ready = VoiceNoteSchema.parse(rawNote);
    expect(ready.status).toBe(VoiceNoteStatus.Ready);
    expect(ready.suggested_tasks).toHaveLength(1);
    const suggestedId = ready.suggested_tasks[0]?.id;
    if (suggestedId === undefined) {
      throw new Error("Expected suggested task");
    }

    // Stream Range 206
    const rangeRes = await app.request(`/api/v1/voice-notes/${noteId}/audio`, {
      headers: {
        Authorization: `Bearer ${ADMIN_TOKEN}`,
        Range: "bytes=1-4",
      },
    });
    expect(rangeRes.status).toBe(206);
    expect(rangeRes.headers.get("content-range")).toBe("bytes 1-4/10");
    expect(new Uint8Array(await rangeRes.arrayBuffer())).toEqual(
      new Uint8Array([2, 3, 4, 5]),
    );

    // Atomic promotion matches Work project case-insensitively
    const promoteRes = await app.request(
      `/api/v1/voice-notes/${noteId}/suggested-tasks/${suggestedId}/promote`,
      { method: "POST", headers: jsonHeaders() },
    );
    expect(promoteRes.status).toBe(200);
    const promoted = z
      .object({
        task: z.object({
          id: z.uuid(),
          project_id: z.uuid(),
          title: z.string(),
          due_date: z.string(),
        }),
        voice_note: VoiceNoteSchema,
      })
      .parse(await promoteRes.json());
    expect(promoted.task.project_id).toBe(workProject.id);
    expect(promoted.task.due_date).toBe("2026-12-11");
    expect(promoted.voice_note.suggested_tasks[0]?.created_task_id).toBe(
      promoted.task.id,
    );

    // MutationEvent recorded with entity_type = "voice_note"
    const mutationsRes = await app.request(
      `/api/v1/mutations?entity_type=voice_note&entity_id=${noteId}`,
      { headers: jsonHeaders() },
    );
    expect(mutationsRes.status).toBe(200);
    const mutations = z
      .object({ items: z.array(z.object({ action: z.string() })) })
      .parse(await mutationsRes.json());
    expect(mutations.items.length).toBeGreaterThanOrEqual(2);

    // Sync delta + soft delete tombstone
    const sync1Res = await app.request("/api/v1/sync", {
      method: "POST",
      headers: jsonHeaders(),
      body: JSON.stringify({ commands: [] }),
    });
    const sync1 = z
      .object({
        sync_token: z.string(),
        voice_notes: z.array(VoiceNoteSchema),
      })
      .parse(await sync1Res.json());
    expect(sync1.voice_notes.some((vn) => vn.id === noteId)).toBe(true);

    const sync2Res = await app.request("/api/v1/sync", {
      method: "POST",
      headers: jsonHeaders(),
      body: JSON.stringify({
        sync_token: sync1.sync_token,
        commands: [
          {
            uuid: "pg-vn-del-1",
            command: { type: "VoiceNoteDelete", args: { id: noteId } },
          },
        ],
      }),
    });
    const sync2 = z
      .object({
        sync_status: z.record(z.string(), z.string()),
        voice_notes: z.array(VoiceNoteSchema),
      })
      .parse(await sync2Res.json());
    expect(sync2.sync_status["pg-vn-del-1"]).toBe("ok");
    expect(sync2.voice_notes).toHaveLength(1);
    expect(sync2.voice_notes[0]?.is_deleted).toBe(true);
  });
});
