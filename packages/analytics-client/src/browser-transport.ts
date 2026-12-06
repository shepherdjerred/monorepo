import type {
  CaptureBatchRequest,
  CaptureEventPayload,
  CaptureTransport,
  FetchLike,
} from "./shared.ts";

export type BrowserTransportOptions = {
  readonly endpoint: string;
  readonly siteKey: string;
  readonly writeToken: string;
  readonly flushAt: number;
  readonly flushIntervalMs: number;
  readonly fetch: FetchLike;
  readonly sendBeacon?:
    | ((url: string | URL, data?: BodyInit | null) => boolean)
    | undefined;
  readonly now: () => number;
  readonly onError?: ((error: unknown) => void) | undefined;
};

export type BrowserBatchTransport = {
  enqueue: (
    event: CaptureEventPayload,
    options?: {
      readonly instant?: boolean | undefined;
      readonly transport?: CaptureTransport | undefined;
    },
  ) => void;
  flush: (transport?: CaptureTransport) => Promise<void>;
  clear: () => void;
  size: () => number;
  destroy: () => void;
};

/**
 * Manages browser event batching, periodic timer flushing, `fetch` with
 * `keepalive: true`, and `navigator.sendBeacon` with automatic fetch fallback.
 */
export function createBrowserBatchTransport(
  options: BrowserTransportOptions,
): BrowserBatchTransport {
  let queue: CaptureEventPayload[] = [];
  let flushTimer: ReturnType<typeof setTimeout> | undefined;
  let destroyed = false;
  const inFlight = new Set<Promise<void>>();

  function clearFlushTimer(): void {
    if (flushTimer !== undefined) {
      globalThis.clearTimeout(flushTimer);
      flushTimer = undefined;
    }
  }

  function scheduleFlushTimer(): void {
    if (flushTimer !== undefined || destroyed) {
      return;
    }
    flushTimer = globalThis.setTimeout(() => {
      flushTimer = undefined;
      void flush("fetch");
    }, options.flushIntervalMs);
  }

  async function sendViaFetch(body: string): Promise<void> {
    try {
      const response = await options.fetch(options.endpoint, {
        method: "POST",
        keepalive: true,
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${options.writeToken}`,
        },
        body,
      });
      if (!response.ok) {
        options.onError?.(
          new Error(
            `Analytics ingest returned HTTP ${String(response.status)}`,
          ),
        );
      }
    } catch (error) {
      options.onError?.(error);
    }
  }

  function trySendBeacon(body: string): boolean {
    if (options.sendBeacon === undefined) {
      return false;
    }
    try {
      const blob = new Blob([body], { type: "text/plain;charset=UTF-8" });
      return options.sendBeacon(options.endpoint, blob);
    } catch {
      return false;
    }
  }

  function sendBatch(
    batch: readonly CaptureEventPayload[],
    transport: CaptureTransport,
  ): Promise<void> {
    if (batch.length === 0) {
      return Promise.resolve();
    }
    const payload: CaptureBatchRequest = {
      site_key: options.siteKey,
      token: options.writeToken,
      sent_at: new Date(options.now()).toISOString(),
      batch,
    };
    const body = JSON.stringify(payload);

    if (transport === "sendBeacon" && trySendBeacon(body)) {
      return Promise.resolve();
    }

    const requestPromise = sendViaFetch(body);
    inFlight.add(requestPromise);
    void (async () => {
      try {
        await requestPromise;
      } finally {
        inFlight.delete(requestPromise);
      }
    })();
    return requestPromise;
  }

  async function flush(transport: CaptureTransport = "fetch"): Promise<void> {
    clearFlushTimer();
    const batch = queue;
    queue = [];
    if (batch.length > 0) {
      await sendBatch(batch, transport);
    }
    if (inFlight.size > 0) {
      await Promise.all(inFlight);
    }
  }

  return {
    enqueue(event, enqueueOptions): void {
      if (destroyed) {
        return;
      }
      queue.push(event);
      if (enqueueOptions?.instant === true) {
        void flush(enqueueOptions.transport ?? "sendBeacon");
        return;
      }
      if (queue.length >= options.flushAt) {
        void flush("fetch");
      } else {
        scheduleFlushTimer();
      }
    },
    flush,
    clear(): void {
      queue = [];
      clearFlushTimer();
    },
    size: () => queue.length,
    destroy(): void {
      if (destroyed) {
        return;
      }
      if (queue.length > 0) {
        void flush("sendBeacon");
      }
      destroyed = true;
      clearFlushTimer();
    },
  };
}
