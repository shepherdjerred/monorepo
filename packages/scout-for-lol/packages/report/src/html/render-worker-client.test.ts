import { afterEach, expect, test, vi } from "vitest";
import type { RenderWorkerRequest } from "#src/html/render-worker-protocol.ts";
import { createRenderWorkerClient } from "#src/html/render-worker-client.ts";

const workers: TestWorker[] = [];

class TestWorker extends EventTarget {
  readonly postMessage = vi.fn<(request: RenderWorkerRequest) => void>();
  readonly terminate = vi.fn();

  constructor() {
    super();
    workers.push(this);
  }

  ready() {
    this.dispatchEvent(
      new MessageEvent("message", { data: { kind: "render-worker-ready" } }),
    );
  }

  reply() {
    const request = this.postMessage.mock.calls.at(-1)?.[0];
    if (request === undefined)
      throw new Error("No render request was dispatched");
    this.dispatchEvent(
      new MessageEvent("message", {
        data: {
          id: request.id,
          ok: true,
          result: { kind: "png", bytes: new Uint8Array([137, 80, 78, 71]) },
          missedItemIds: [],
        },
      }),
    );
  }
}

afterEach(() => {
  vi.unstubAllGlobals();
  workers.length = 0;
});

const firstTask = { kind: "svgToPng", svg: "<svg id='first'/>" } as const;
const skippedTask = { kind: "svgToPng", svg: "<svg id='skipped'/>" } as const;
const nextTask = { kind: "svgToPng", svg: "<svg id='next'/>" } as const;
const png = Buffer.from([137, 80, 78, 71]);

async function workerAt(index: number): Promise<TestWorker> {
  // Dispatch awaits its queue slot before constructing the worker.
  await Promise.resolve();
  const worker = workers[index];
  if (worker === undefined) throw new Error("No render worker was started");
  return worker;
}

test("aborting a queued render leaves the current worker and skips the canceled task", async () => {
  vi.stubGlobal("Worker", TestWorker);
  const client = createRenderWorkerClient();
  const controller = new AbortController();
  const first = client.runPng(firstTask);
  const queued = client.runPng(skippedTask, controller.signal);
  const next = client.runPng(nextTask);
  const worker = await workerAt(0);
  worker.ready();
  controller.abort();

  await expect(queued).rejects.toMatchObject({ name: "AbortError" });
  worker.reply();
  await expect(first).resolves.toEqual(png);
  // A released slot grants the next request, which then awaits worker readiness.
  await Promise.resolve();
  worker.reply();
  await expect(next).resolves.toEqual(png);
  expect(
    worker.postMessage.mock.calls.map(([request]) => request.task),
  ).toEqual([firstTask, nextTask]);
  expect(worker.terminate).not.toHaveBeenCalled();
  client.dispose();
});

test("aborting an active render replaces the worker and lets the queue continue", async () => {
  vi.stubGlobal("Worker", TestWorker);
  const client = createRenderWorkerClient();
  const controller = new AbortController();
  const first = client.runPng(firstTask, controller.signal);
  const next = client.runPng(nextTask);
  const worker = await workerAt(0);
  worker.ready();
  await Promise.resolve();
  expect(worker.postMessage).toHaveBeenCalledTimes(1);

  controller.abort();
  await expect(first).rejects.toMatchObject({ name: "AbortError" });
  const replacement = await workerAt(1);
  expect(worker.terminate).toHaveBeenCalledTimes(1);
  // A late close from the terminated thread cannot stop its replacement.
  worker.dispatchEvent(new Event("close"));
  replacement.ready();
  await Promise.resolve();
  replacement.reply();
  await expect(next).resolves.toEqual(png);
  client.dispose();
});

test("a stalled worker startup can be aborted before dispatch", async () => {
  vi.stubGlobal("Worker", TestWorker);
  const client = createRenderWorkerClient();
  const controller = new AbortController();
  const first = client.runPng(firstTask, controller.signal);
  const worker = await workerAt(0);
  controller.abort();

  await expect(first).rejects.toMatchObject({ name: "AbortError" });
  expect(worker.terminate).toHaveBeenCalledTimes(1);
  expect(worker.postMessage).not.toHaveBeenCalled();
  client.dispose();
});
