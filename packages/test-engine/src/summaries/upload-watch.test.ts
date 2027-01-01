import { expect, test, vi } from "vitest";
import { buildSampleRuns } from "@shepherdjerred/test-engine/fixtures.ts";
import { InMemoryTestEngineRepository } from "@shepherdjerred/test-engine/store/repository-memory.ts";
import { createIngestRunHandler } from "@shepherdjerred/test-engine/ingest.ts";
import { Hono } from "hono";
import { createUploadWatch } from "./upload-watch.ts";

const NOW = new Date("2026-12-26T12:00:00.000Z");

test("remembers only uploads that failed or were slow for their size", () => {
  const watch = createUploadWatch(() => NOW);
  watch.record({ results: 100, durationMs: 3000, failed: false });
  watch.record({ results: 40_000, durationMs: 12_000, failed: false });
  expect(watch.lastTroubled()).toBeNull();

  watch.record({ results: 100, durationMs: 4000, failed: false });
  expect(watch.lastTroubled()).toEqual({
    at: NOW.toISOString(),
    reason: "an upload of 100 results took 4.0 seconds",
  });

  watch.record({ results: 5, durationMs: 500, failed: true });
  watch.record({ results: 5, durationMs: 10, failed: false });
  expect(watch.lastTroubled()?.reason).toBe(
    "an upload of 5 results failed after 0.5 seconds",
  );
});

test("the upload handler reports stored and failed uploads", async () => {
  const [run] = buildSampleRuns(NOW);
  const repository = new InMemoryTestEngineRepository(() => NOW);
  const onFinished = vi.fn();
  const app = new Hono();
  app.post("/", createIngestRunHandler({ repository, onFinished }));
  app.onError((_, context) => context.text("failed", 500));
  const upload = () =>
    app.request("/", { method: "POST", body: JSON.stringify(run) });

  const first = await upload();
  expect(first.status).toBe(200);
  vi.spyOn(repository, "ingestRun").mockRejectedValue(new Error("no space"));
  const second = await upload();
  expect(second.status).toBe(500);
  const results = run?.testCases.length;
  expect(onFinished.mock.calls).toMatchObject([
    [{ results, failed: false }],
    [{ results, failed: true }],
  ]);
});
