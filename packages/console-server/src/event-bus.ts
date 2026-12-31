import type { SSEMessage, SSEStreamingApi } from "hono/streaming";

/** Below Bun's default 10 s idle timeout, so idle SSE streams stay open. */
export const DEFAULT_SSE_HEARTBEAT_MS = 8000;
/** A subscriber this far behind is cut off; it reconnects and refetches. */
export const DEFAULT_SSE_MAX_QUEUED = 1000;
const DEFAULT_SSE_RETRY_MS = 3000;
const DEFAULT_ERROR_EVENT_NAME = "console_event_bus_listener_failed";

export type EventBusListener<TFrame> = (frame: TFrame) => void;

export type EventBusOptions = {
  /**
   * Structured log event name emitted to `console.error` when a listener
   * throws. Ignored when `onListenerError` is supplied.
   */
  readonly errorEventName?: string;
  /** Custom error handler invoked when a listener throws during `publish`. */
  readonly onListenerError?: (error: unknown) => void;
};

/**
 * In-process fan-out bus for single-replica console SSE streams.
 */
export type EventBus<TFrame> = {
  readonly publish: (frame: TFrame) => void;
  /** Subscribe to published frames. Returns an idempotent unsubscribe callback. */
  readonly subscribe: (listener: EventBusListener<TFrame>) => () => void;
  readonly subscriberCount: () => number;
  /** Remove all registered listeners. */
  readonly clear: () => void;
};

function defaultListenerErrorLogger(
  eventName: string,
): (error: unknown) => void {
  return (error: unknown) => {
    console.error(
      JSON.stringify({
        level: "error",
        message: eventName,
        error: error instanceof Error ? error.message : String(error),
      }),
    );
  };
}

/**
 * Create a typed in-process event bus with error isolation between listeners
 * and idempotent unsubscribe callbacks.
 */
export function createEventBus<TFrame>(
  options: EventBusOptions = {},
): EventBus<TFrame> {
  const listeners = new Set<EventBusListener<TFrame>>();
  const handleError =
    options.onListenerError ??
    defaultListenerErrorLogger(
      options.errorEventName ?? DEFAULT_ERROR_EVENT_NAME,
    );

  return {
    publish: (frame) => {
      for (const listener of listeners) {
        try {
          listener(frame);
        } catch (error: unknown) {
          handleError(error);
        }
      }
    },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    subscriberCount: () => listeners.size,
    clear: () => {
      listeners.clear();
    },
  };
}

export type EventBusSSEOptions<TFrame> = {
  readonly bus: Pick<EventBus<TFrame>, "subscribe">;
  readonly format: (frame: NoInfer<TFrame>, sequence: number) => SSEMessage;
  readonly filter?: (frame: NoInfer<TFrame>) => boolean;
  readonly heartbeatMs?: number;
  readonly maxQueued?: number;
  readonly retryMs?: number;
  /** Optional external abort signal that ends the stream cleanly. */
  readonly signal?: AbortSignal;
  /**
   * Optional hook invoked before each heartbeat comment. Return `false` to
   * end the stream cleanly (e.g., when a feature flag turns off).
   */
  readonly onHeartbeat?: () => boolean | Promise<boolean>;
};

function createIdleWaiter(heartbeatMs: number) {
  let wake: (() => void) | undefined;
  return {
    wake: () => wake?.(),
    idle: () =>
      new Promise<void>((resolve) => {
        const timer = setTimeout(() => {
          wake?.();
        }, heartbeatMs);
        wake = () => {
          clearTimeout(timer);
          wake = undefined;
          resolve();
        };
      }),
  };
}

/**
 * Pump frames from an `EventBus` onto a Hono `SSEStreamingApi` response with
 * bounded per-subscriber queueing, heartbeats, and clean abort teardown.
 */
export async function streamEventBusSSE<TFrame>(
  stream: SSEStreamingApi,
  options: EventBusSSEOptions<TFrame>,
): Promise<void> {
  const heartbeatMs = options.heartbeatMs ?? DEFAULT_SSE_HEARTBEAT_MS;
  const maxQueued = options.maxQueued ?? DEFAULT_SSE_MAX_QUEUED;
  const retryMs = options.retryMs ?? DEFAULT_SSE_RETRY_MS;
  const matchesFrame = options.filter;

  const queue: TFrame[] = [];
  let open = true;
  let overflowed = false;
  const isLive = () =>
    open && !overflowed && !stream.aborted && options.signal?.aborted !== true;
  const waiter = createIdleWaiter(heartbeatMs);

  const close = () => {
    open = false;
    waiter.wake();
  };

  const unsubscribe = options.bus.subscribe((frame) => {
    if (!isLive()) return;
    if (matchesFrame !== undefined && !matchesFrame(frame)) return;
    if (queue.length >= maxQueued) {
      overflowed = true;
    } else {
      queue.push(frame);
    }
    waiter.wake();
  });

  stream.onAbort(close);
  options.signal?.addEventListener("abort", close, { once: true });

  let sequence = 0;
  try {
    await stream.write(`retry: ${String(retryMs)}\n: connected\n\n`);
    while (isLive()) {
      const frame = queue.shift();
      if (frame !== undefined) {
        sequence += 1;
        await stream.writeSSE(options.format(frame, sequence));
        continue;
      }
      await waiter.idle();
      if (queue.length > 0 || !isLive()) continue;
      if (options.onHeartbeat !== undefined && !(await options.onHeartbeat())) {
        break;
      }
      await stream.write(": heartbeat\n\n");
    }
  } finally {
    close();
    options.signal?.removeEventListener("abort", close);
    unsubscribe();
  }
}
