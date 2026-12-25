import { getItemImage } from "#src/game-images/image-cache.ts";
import {
  RenderWorkerReadyMessageSchema,
  RenderWorkerResponseSchema,
  type RenderWorkerRequest,
  type RenderWorkerResponse,
  type RenderWorkerTask,
} from "#src/html/render-worker-protocol.ts";

/**
 * Keep CPU-bound Satori + `@resvg/resvg-js` rasterization off the main JS event
 * loop so real-time activities sharing the process (such as Temporal
 * `deliverNotification` heartbeats) never stall behind 4760x3500 canvas work.
 *
 * A single dedicated worker thread with a FIFO concurrency gate bounds peak
 * native/WASM memory (RGBA pixel buffers + CJK OpenType tables) to one active
 * render at a time while keeping fonts and Data Dragon assets warm across jobs.
 */
const DEFAULT_MAX_CONCURRENCY = 1;

type PendingRequest = {
  readonly resolve: (
    response: Extract<RenderWorkerResponse, { ok: true }>,
  ) => void;
  readonly reject: (error: Error) => void;
};

type ActiveWorkerHandle = {
  readonly worker: Worker;
  readonly ready: Promise<void>;
  readonly rejectReady: (error: Error) => void;
};

export type RenderWorkerClientOptions = {
  readonly maxConcurrency?: number;
  readonly workerUrl?: string;
};

export type RenderWorkerClient = {
  readonly runSvg: (
    task: RenderWorkerTask,
    signal?: AbortSignal,
  ) => Promise<string>;
  readonly runPng: (
    task: RenderWorkerTask,
    signal?: AbortSignal,
  ) => Promise<Buffer>;
  readonly dispose: () => void;
};

export function resolveRenderWorkerUrl(
  metaUrl: string = import.meta.url,
): string {
  return metaUrl.endsWith(".ts") || metaUrl.endsWith(".tsx")
    ? new URL("render-worker.ts", metaUrl).href
    : new URL("render-worker.js", metaUrl).href;
}

function refWorker(worker: Worker): void {
  if ("ref" in worker && typeof worker.ref === "function") {
    worker.ref();
  }
}

function unrefWorker(worker: Worker): void {
  if ("unref" in worker && typeof worker.unref === "function") {
    worker.unref();
  }
}

function replayMissedItems(missedItemIds: readonly number[]): void {
  for (const itemId of missedItemIds) {
    // Replays `onItemMissHandler` on the main thread for metrics and logging.
    getItemImage(itemId);
  }
}

function reconstructWorkerError(serialized: {
  readonly name: string;
  readonly message: string;
  readonly stack?: string | undefined;
}): Error {
  const error = new Error(serialized.message);
  error.name = serialized.name;
  if (serialized.stack !== undefined) {
    error.stack = serialized.stack;
  }
  return error;
}

function renderAbortError(signal: AbortSignal): Error {
  const reason: unknown = signal.reason;
  return reason instanceof Error
    ? reason
    : new DOMException("Report render aborted", "AbortError");
}

function createRenderQueue(maxConcurrency: number) {
  let activeCount = 0;
  let closed: Error | undefined;
  const waitQueue: {
    readonly grant: () => void;
    readonly reject: (error: Error) => void;
  }[] = [];
  const assertOpen = (): void => {
    if (closed !== undefined) throw closed;
  };

  const acquireSlot = async (signal?: AbortSignal): Promise<void> => {
    signal?.throwIfAborted();
    assertOpen();
    if (activeCount < maxConcurrency) {
      activeCount += 1;
      return;
    }
    await new Promise<void>((resolve, reject) => {
      const waiter = {
        grant: () => {
          signal?.removeEventListener("abort", onAbort);
          activeCount += 1;
          resolve();
        },
        reject: (error: Error) => {
          signal?.removeEventListener("abort", onAbort);
          reject(error);
        },
      };
      const onAbort = () => {
        const index = waitQueue.indexOf(waiter);
        if (index !== -1) {
          waitQueue.splice(index, 1);
        }
        if (signal !== undefined) {
          waiter.reject(renderAbortError(signal));
        }
      };
      waitQueue.push(waiter);
      signal?.addEventListener("abort", onAbort, { once: true });
    });
  };

  const releaseSlot = (): void => {
    activeCount -= 1;
    waitQueue.shift()?.grant();
  };

  const close = (error: Error): void => {
    closed = error;
    for (const waiter of waitQueue.splice(0)) {
      waiter.reject(error);
    }
  };

  return { acquireSlot, releaseSlot, assertOpen, close };
}

export function createRenderWorkerClient(
  options: RenderWorkerClientOptions = {},
): RenderWorkerClient {
  const queue = createRenderQueue(
    Math.max(1, options.maxConcurrency ?? DEFAULT_MAX_CONCURRENCY),
  );
  const resolvedWorkerUrl = options.workerUrl ?? resolveRenderWorkerUrl();
  let nextRequestId = 1;
  let handle: ActiveWorkerHandle | undefined;
  const pending = new Map<number, PendingRequest>();

  const failAllPending = (cause: Error): void => {
    const entries = [...pending.values()];
    pending.clear();
    const deadHandle = handle;
    handle = undefined;
    if (deadHandle !== undefined) {
      deadHandle.rejectReady(cause);
      unrefWorker(deadHandle.worker);
      deadHandle.worker.terminate();
    }
    for (const entry of entries) {
      entry.reject(cause);
    }
  };

  const ensureWorker = (): ActiveWorkerHandle => {
    if (handle !== undefined) {
      return handle;
    }
    const created = new Worker(resolvedWorkerUrl);
    refWorker(created);

    const ready = Promise.withResolvers<undefined>();

    created.addEventListener("message", (event: MessageEvent<unknown>) => {
      if (handle?.worker !== created) return;
      if (RenderWorkerReadyMessageSchema.safeParse(event.data).success) {
        ready.resolve(undefined);
        if (pending.size === 0) {
          unrefWorker(created);
        }
        return;
      }

      const parsed = RenderWorkerResponseSchema.safeParse(event.data);
      if (!parsed.success) {
        failAllPending(
          new Error(
            `Invalid response from report render worker: ${parsed.error.message}`,
          ),
        );
        return;
      }
      const response = parsed.data;
      const entry = pending.get(response.id);
      if (entry === undefined) {
        return;
      }
      pending.delete(response.id);
      if (pending.size === 0) {
        unrefWorker(created);
      }
      replayMissedItems(response.missedItemIds);
      if (response.ok) {
        entry.resolve(response);
      } else {
        entry.reject(reconstructWorkerError(response.error));
      }
    });

    created.addEventListener("error", (event: ErrorEvent) => {
      if (handle?.worker !== created) return;
      const message =
        event.message.length > 0
          ? event.message
          : "Report render worker crashed";
      failAllPending(new Error(message));
    });

    created.addEventListener("close", () => {
      if (handle?.worker !== created) return;
      failAllPending(
        new Error("Report render worker exited before completing render"),
      );
    });

    handle = {
      worker: created,
      ready: ready.promise,
      rejectReady: ready.reject,
    };
    return handle;
  };

  const dispatch = async (
    task: RenderWorkerTask,
    signal?: AbortSignal,
  ): Promise<Extract<RenderWorkerResponse, { ok: true }>> => {
    await queue.acquireSlot(signal);
    let active: ActiveWorkerHandle | undefined;
    const onAbort = () => {
      if (signal !== undefined && active !== undefined && handle === active) {
        // The worker cannot interrupt a synchronous rasterization. Terminate
        // it so the next queued request can use a fresh thread.
        failAllPending(renderAbortError(signal));
      }
    };
    try {
      signal?.throwIfAborted();
      queue.assertOpen();
      const current = ensureWorker();
      active = current;
      signal?.addEventListener("abort", onAbort, { once: true });
      refWorker(current.worker);
      await current.ready;
      signal?.throwIfAborted();
      if (handle !== current) {
        throw new Error("Report render worker stopped before dispatch");
      }
      const id = nextRequestId;
      nextRequestId += 1;
      const request: RenderWorkerRequest = { id, task };
      return await new Promise<Extract<RenderWorkerResponse, { ok: true }>>(
        (resolve, reject) => {
          pending.set(id, { resolve, reject });
          refWorker(current.worker);
          try {
            current.worker.postMessage(request);
          } catch (error) {
            pending.delete(id);
            if (pending.size === 0) {
              unrefWorker(current.worker);
            }
            reject(
              error instanceof Error
                ? error
                : new Error(
                    `Failed to post task to render worker: ${String(error)}`,
                  ),
            );
          }
        },
      );
    } finally {
      signal?.removeEventListener("abort", onAbort);
      queue.releaseSlot();
    }
  };

  return {
    runSvg: async (task, signal) => {
      const response = await dispatch(task, signal);
      if (response.result.kind !== "svg") {
        throw new Error(
          `Expected SVG result from render worker, received ${response.result.kind}`,
        );
      }
      return response.result.svg;
    },
    runPng: async (task, signal) => {
      const response = await dispatch(task, signal);
      if (response.result.kind !== "png") {
        throw new Error(
          `Expected PNG result from render worker, received ${response.result.kind}`,
        );
      }
      const { bytes } = response.result;
      return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    },
    dispose: () => {
      const error = new Error("Report render worker client disposed");
      queue.close(error);
      failAllPending(error);
    },
  };
}

const defaultRenderWorkerClient = createRenderWorkerClient();

export async function runSvgRenderInWorker(
  task: RenderWorkerTask,
  signal?: AbortSignal,
): Promise<string> {
  return await defaultRenderWorkerClient.runSvg(task, signal);
}

export async function runPngRenderInWorker(
  task: RenderWorkerTask,
  signal?: AbortSignal,
): Promise<Buffer> {
  return await defaultRenderWorkerClient.runPng(task, signal);
}
