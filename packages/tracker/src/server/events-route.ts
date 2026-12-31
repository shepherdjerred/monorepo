import { TRPCError } from "@trpc/server";
import type { Env, Hono } from "hono";
import { streamSSE, type SSEStreamingApi } from "hono/streaming";
import { z } from "zod";
import type { ChangeHub } from "#infrastructure/change-hub.ts";
import { presentActor } from "#infrastructure/issue-repository.ts";
import type { LiveMessage } from "#shared/live-updates.ts";
import { IdentifierSchema } from "#shared/schema.ts";
import { procedure } from "./rpc.ts";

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
  function registerRoute<E extends Env>(app: Hono<E>) {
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

/**
 * Live stream of committed changes over SSE (`httpSubscriptionLink`).
 * Starts with `resync` on every (re)connect, then emits each committed change.
 * Shares `follow` with the legacy `GET /api/events/stream` route.
 */
export const liveEventsProcedure = procedure
  .use(async ({ ctx, next }) => {
    if (ctx.liveEvents === undefined || !(await ctx.liveUpdatesEnabled())) {
      throw new TRPCError({ code: "NOT_FOUND", message: "Not found" });
    }
    return next({ ctx: { ...ctx, liveEvents: ctx.liveEvents } });
  })
  .subscription(async function* live({ ctx, signal }) {
    yield* ctx.liveEvents(signal ?? new AbortController().signal);
  });

const eventsInput = z
  .object({
    identifier: IdentifierSchema.optional(),
    actorKey: z.string().optional(),
    cursor: z.string().optional(),
    limit: z.number().int().min(1).max(500).default(100),
  })
  .default({ limit: 100 });

const eventOutput = z.object({
  id: z.string(),
  entityType: z.string(),
  entityId: z.string(),
  issueId: z.string().nullable(),
  issueIdentifier: z.string().nullable(),
  action: z.string(),
  actorId: z.string(),
  occurredAt: z.date(),
  changes: z.unknown(),
  before: z.unknown(),
  after: z.unknown(),
  requestId: z.string(),
  sourceIdentity: z.string().nullable(),
  rawSourcePayload: z.unknown(),
  actor: z.object({
    id: z.string(),
    key: z.string(),
    kind: z.enum(["human", "agent", "runner"]),
    name: z.string(),
    firstSeenAt: z.date(),
    lastSeenAt: z.date(),
    seenCount: z.number(),
    firstMetadata: z.unknown(),
    metadata: z.unknown(),
  }),
});

/** Shared paginated audit-event query backing `events.list`, `issues.activity`, and `actors.activity`. */
export const activityProcedure = procedure
  .input(eventsInput)
  .output(z.array(eventOutput))
  .query(async ({ ctx, input }) => {
    const events = await ctx.issues.database.event.findMany({
      where: {
        ...(input.identifier === undefined
          ? {}
          : { issueIdentifier: input.identifier }),
        ...(input.actorKey === undefined
          ? {}
          : { actor: { key: input.actorKey } }),
      },
      include: { actor: true },
      orderBy: [{ occurredAt: "desc" }, { id: "asc" }],
      take: input.limit,
      ...(input.cursor === undefined
        ? {}
        : { cursor: { id: input.cursor }, skip: 1 }),
    });
    return events.map((event) => ({
      ...event,
      actor: presentActor(event.actor),
      changes: event.changes,
      before: event.before,
      after: event.after,
      rawSourcePayload: event.rawSourcePayload,
    }));
  });
