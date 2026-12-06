import {
  type AnalyticsProperties,
  type CaptureBatchRequest,
  type CaptureEventPayload,
  type FetchLike,
  generateUuid,
  normalizeIngestEndpoint,
} from "./shared.ts";

export type AnalyticsNodeClientOptions = {
  readonly ingestUrl: string;
  readonly siteKey: string;
  readonly writeToken: string;
  readonly flushAt?: number | undefined;
  readonly flushIntervalMs?: number | undefined;
  readonly disableGeoip?: boolean | undefined;
  readonly timeoutMs?: number | undefined;
  readonly fetch?: FetchLike | undefined;
  readonly onError?: ((error: unknown) => void) | undefined;
};

export type NodeCaptureInput = {
  readonly distinctId: string;
  readonly event: string;
  readonly properties?: AnalyticsProperties | undefined;
  readonly timestamp?: string | Date | undefined;
  readonly insertId?: string | undefined;
  readonly sessionId?: string | undefined;
  readonly anonDistinctId?: string | undefined;
  readonly disableGeoip?: boolean | undefined;
};

export type AnalyticsNodeClient = {
  capture: (input: NodeCaptureInput) => void;
  flush: () => Promise<void>;
  shutdown: () => Promise<void>;
};

const DEFAULT_FLUSH_AT = 20;
const DEFAULT_FLUSH_INTERVAL_MS = 5000;
const DEFAULT_TIMEOUT_MS = 5000;

function formatTimestamp(timestamp: string | Date | undefined): string {
  if (timestamp instanceof Date) {
    return timestamp.toISOString();
  }
  if (typeof timestamp === "string" && timestamp.length > 0) {
    return timestamp;
  }
  return new Date().toISOString();
}

function unrefTimer(timer: ReturnType<typeof setInterval>): void {
  if (typeof timer === "object") {
    const unrefFn: unknown = Reflect.get(timer, "unref");
    if (typeof unrefFn === "function") {
      Reflect.apply(unrefFn, timer, []);
    }
  }
}

/**
 * Zero-dependency server-side analytics batch client using standard `fetch`
 * with per-request abort timeout and non-throwing error reporting.
 */
export function createAnalyticsNodeClient(
  options: AnalyticsNodeClientOptions,
): AnalyticsNodeClient {
  const endpoint = normalizeIngestEndpoint(options.ingestUrl);
  const flushAt = Math.max(1, options.flushAt ?? DEFAULT_FLUSH_AT);
  const flushIntervalMs = Math.max(
    100,
    options.flushIntervalMs ?? DEFAULT_FLUSH_INTERVAL_MS,
  );
  const timeoutMs = Math.max(100, options.timeoutMs ?? DEFAULT_TIMEOUT_MS);
  const fetchFn = options.fetch ?? globalThis.fetch.bind(globalThis);

  let queue: CaptureEventPayload[] = [];
  let timer: ReturnType<typeof setInterval> | undefined;
  let closed = false;
  const inFlight = new Set<Promise<void>>();

  function reportError(error: unknown): void {
    options.onError?.(error);
  }

  function clearFlushInterval(): void {
    if (timer !== undefined) {
      globalThis.clearInterval(timer);
      timer = undefined;
    }
  }

  function ensureFlushInterval(): void {
    if (timer !== undefined || closed) {
      return;
    }
    timer = globalThis.setInterval(() => {
      if (queue.length > 0) {
        void flush();
      }
    }, flushIntervalMs);
    unrefTimer(timer);
  }

  async function sendBatch(
    batch: readonly CaptureEventPayload[],
  ): Promise<void> {
    const controller = new AbortController();
    const timeoutHandle = globalThis.setTimeout(() => {
      controller.abort(
        new Error(`Analytics ingest timed out after ${String(timeoutMs)}ms`),
      );
    }, timeoutMs);

    const payload: CaptureBatchRequest = {
      site_key: options.siteKey,
      token: options.writeToken,
      sent_at: new Date().toISOString(),
      batch,
    };

    try {
      const response = await fetchFn(endpoint, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${options.writeToken}`,
        },
        body: JSON.stringify(payload),
        signal: controller.signal,
      });
      if (!response.ok) {
        reportError(
          new Error(
            `Analytics ingest returned HTTP ${String(response.status)}`,
          ),
        );
      }
    } catch (error) {
      reportError(error);
    } finally {
      globalThis.clearTimeout(timeoutHandle);
    }
  }

  async function flush(): Promise<void> {
    const batch = queue;
    queue = [];
    if (batch.length > 0) {
      const pending = sendBatch(batch);
      inFlight.add(pending);
      try {
        await pending;
      } finally {
        inFlight.delete(pending);
      }
    }
    if (inFlight.size > 0) {
      await Promise.all(inFlight);
    }
  }

  function capture(input: NodeCaptureInput): void {
    if (closed) {
      return;
    }
    const disableGeoip = input.disableGeoip ?? options.disableGeoip;
    const payload: CaptureEventPayload = {
      event: input.event,
      distinct_id: input.distinctId,
      ...(input.sessionId === undefined ? {} : { session_id: input.sessionId }),
      ...(input.anonDistinctId === undefined
        ? {}
        : { anon_distinct_id: input.anonDistinctId }),
      timestamp: formatTimestamp(input.timestamp),
      insert_id:
        input.insertId !== undefined && input.insertId.length > 0
          ? input.insertId
          : generateUuid(),
      ...(input.properties === undefined
        ? {}
        : { properties: input.properties }),
      ...(disableGeoip === undefined ? {} : { disable_geoip: disableGeoip }),
    };

    queue.push(payload);
    if (queue.length >= flushAt) {
      void flush();
    } else {
      ensureFlushInterval();
    }
  }

  async function shutdown(): Promise<void> {
    closed = true;
    clearFlushInterval();
    await flush();
  }

  return {
    capture,
    flush,
    shutdown,
  };
}
