import { listenForServerErrors } from "@shepherdjerred/bugsink-config/testing";
import { expect, onTestFinished, test } from "vitest";
import { createFacetApp } from "../app.ts";
import { InMemoryFacetStore } from "../v1/stores/in-memory-store.ts";
import { VoiceNoteProcessor } from "../v1/voice-notes/processor.ts";

const REQUEST_ID = "00000000-0000-4000-8000-000000000001";

class BrokenStore extends InMemoryFacetStore {
  override countActiveTasks(): Promise<number> {
    return Promise.reject(new Error("connection refused"));
  }

  override getVoiceNote(): Promise<never> {
    return Promise.reject(new Error("connection refused"));
  }

  override updateVoiceNote(): Promise<never> {
    return Promise.reject(new Error("still refused"));
  }
}

test("failed requests, readiness, voice notes and refused tokens are reported", async () => {
  const errors = listenForServerErrors();
  onTestFinished(errors.stop);
  const store = new BrokenStore();
  const app = createFacetApp({
    store,
    getAuthToken: () => "owner-token",
    readyChecks: {
      database: () => Promise.reject(new Error("connection refused")),
    },
  });

  const failed = await app.request("/api/engine-status", {
    headers: {
      authorization: "Bearer owner-token",
      "x-request-id": REQUEST_ID,
    },
  });
  expect(failed.status).toBe(500);
  expect(await failed.json()).toEqual({ error: "Internal server error" });
  const statuses: number[] = [];
  for (const [path, authorization] of [
    ["/readyz", ""],
    ["/readyz", ""],
    ["/api/v1/tasks", "Bearer wrong"],
    ["/api/v1/tasks", "Bearer wrong"],
  ] as const) {
    const response = await app.request(path, { headers: { authorization } });
    statuses.push(response.status);
  }
  expect(statuses).toEqual([503, 503, 401, 401]);

  const processor = new VoiceNoteProcessor({
    store,
    transcriber: { transcribe: () => Promise.reject(new Error("unused")) },
    analyzer: { analyze: () => Promise.reject(new Error("unused")) },
  });
  processor.enqueue("note-1", "user-1");
  await processor.drain();

  const sent = await errors.sent();
  expect(sent).toHaveLength(5);
  expect(sent).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        message: "connection refused",
        tags: expect.objectContaining({
          method: "GET",
          route: "/api/engine-status",
          requestId: REQUEST_ID,
        }),
      }),
      expect.objectContaining({
        tags: expect.objectContaining({ operation: "readiness:database" }),
      }),
      expect.objectContaining({
        tags: expect.objectContaining({ operation: "api-auth" }),
      }),
      expect.objectContaining({
        tags: expect.objectContaining({
          operation: "process-voice-note",
          voiceNoteId: "note-1",
        }),
      }),
      expect.objectContaining({
        message: "still refused",
        tags: expect.objectContaining({
          operation: "record-voice-note-failure",
        }),
      }),
    ]),
  );
});
