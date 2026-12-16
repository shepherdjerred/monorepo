import { TRPCError } from "@trpc/server";
import type { Hono } from "hono";
import { streamSSE, type SSEStreamingApi } from "hono/streaming";
import type { ChangeHub } from "#infrastructure/change-hub.ts";
import type { LiveMessage } from "#shared/live-updates.ts";

/**
 * Below Bun's default 10 s idle timeout, which `Bun.serve` in `main.ts` does
 * not override, so idle streams stay open.
 */
const HEARTBEAT_MS = 8000;
/** A browser this far behind refetches instead of replaying the backlog. */
const MAX_QUEUED = 1000;
const RESYNC: LiveMessage = { type: "resync" };
/** Yielded when a heartbeat passed with nothing to send. */
const IDLE = Symbol("idle");

export type EventsRouteOptions = {
  changes: ChangeHub;
  liveUpdatesEnabled: () => Promise<boolean>;
  heartbeatMs?: number;
};

/** Resolves `idle` on the next `wake` or after one heartbeat; leaves no timer. */
function createWaiter(heartbeatMs: number) {
  let wakeUp: (() => void) | undefined;
  return {
    wake: () => wakeUp?.(),
    idle: () =>
      new Promise<void>((resolve) => {
        const timer = setTimeout(() => {
          wakeUp?.();
        }, heartbeatMs);
        wakeUp = () => {
          clearTimeout(timer);
          wakeUp = undefined;
          resolve();
        };
      }),
  };
}

function writeMessage(
  stream: SSEStreamingApi,
  message: LiveMessage,
  first: boolean,
) {
  return stream.writeSSE({
    event: message.type,
    data: JSON.stringify(message),
    ...(message.type === "change" ? { id: message.eventId } : {}),
    ...(first ? { retry: 3000 } : {}),
  });
}

/** Rate-limits flag reads to one per heartbeat, independent of traffic. */
function createFlagGate(enabled: () => Promise<boolean>, intervalMs: number) {
  let checkedAt = Date.now();
  return {
    due: () => Date.now() - checkedAt >= intervalMs,
    check: () => {
      checkedAt = Date.now();
      return enabled();
    },
  };
}

/**
 * One live connection, transport aside. Subscribes to `changes` first and
 * starts with `resync`, then yields each committed change. Checks the feature
 * flag on each heartbeat so turning live updates off ends open streams within
 * one heartbeat even while changes keep arriving.
 */
async function* follow(
  options: EventsRouteOptions,
  signal: AbortSignal,
  onDelivered: () => void,
): AsyncGenerator<LiveMessage | typeof IDLE> {
  const heartbeatMs = options.heartbeatMs ?? HEARTBEAT_MS;
  // Opens LISTEN on first use when the flag was off at boot.
  void options.changes.start();
  const queue: LiveMessage[] = [RESYNC];
  let open = true;
  const isOpen = () => open && !signal.aborted;
  const waiter = createWaiter(heartbeatMs);
  const close = () => {
    open = false;
    waiter.wake();
  };
  const unsubscribe = options.changes.subscribe({
    message(message) {
      if (queue.length >= MAX_QUEUED) queue.splice(0, queue.length, RESYNC);
      else queue.push(message);
      waiter.wake();
    },
    closed: close,
  });
  signal.addEventListener("abort", close, { once: true });
  try {
    const flag = createFlagGate(options.liveUpdatesEnabled, heartbeatMs);
    while (isOpen()) {
      // Turning the flag off ends open streams within one heartbeat, even
      // while changes keep arriving.
      if (flag.due() && !(await flag.check())) break;
      const message = queue.shift();
      if (message === undefined) {
        await waiter.idle();
        if (queue.length > 0 || !isOpen()) continue;
        if (!(await flag.check())) break;
        yield IDLE;
        continue;
      }
      if (message.type === "change") onDelivered();
      yield message;
    }
  } finally {
    unsubscribe();
    signal.removeEventListener("abort", close);
  }
}

/**
 * Live stream of committed changes, served both as the `events.live` tRPC
 * subscription and on the legacy `GET /api/events/stream` SSE route. Both
 * share `follow` and the same subscriber/delivery counters.
 */
export function createEventsStream(options: EventsRouteOptions) {
  let delivered = 0;
  const countDelivered = () => {
    delivered += 1;
  };

  /**
   * The UI's live change stream as the `events.live` tRPC subscription; the
   * same messages as `/api/events/stream`, whose legacy SSE route stays until
   * its request counter (`tracker_requests_total{route="events"}`) has been
   * zero across a release.
   */
  async function* liveEvents(signal: AbortSignal): AsyncGenerator<LiveMessage> {
    if (!(await options.liveUpdatesEnabled())) {
      throw new TRPCError({ code: "NOT_FOUND", message: "Not found" });
    }
    for await (const item of follow(options, signal, countDelivered)) {
      if (item !== IDLE) yield item;
    }
  }

  /** Legacy SSE route kept alongside `events.live` until callers migrate. */
  function registerRoute(app: Hono) {
    app.get("/api/events/stream", async (c) => {
      if (!(await options.liveUpdatesEnabled()))
        return c.json({ error: "Not found" }, 404);
      return streamSSE(c, async (stream) => {
        const aborted = new AbortController();
        stream.onAbort(() => {
          aborted.abort();
        });
        let first = true;
        for await (const item of follow(
          options,
          aborted.signal,
          countDelivered,
        )) {
          if (stream.aborted) break;
          if (item === IDLE) {
            await stream.write(": heartbeat\n\n");
            continue;
          }
          await writeMessage(stream, item, first);
          first = false;
        }
      });
    });
  }

  return {
    liveEvents,
    registerRoute,
    clients: () => options.changes.subscriberCount(),
    delivered: () => delivered,
  };
}
