import { fetchRequestHandler } from "@trpc/server/adapters/fetch";
import { createLogger } from "@shepherdjerred/otel-ts/logger";
import { Hono } from "hono";
import { Counter, Registry } from "prom-client";
import {
  InMemoryConsumerTokenStore,
  verifyBearerToken,
  type ConsumerTokenStore,
} from "./auth/scopes.ts";
import { buildEventsPage } from "./server/events-page.ts";
import { mailboxRouter, serializeEvent } from "./server/router.ts";
import { NOOP_RAW_EMAIL_OBJECT_STORE } from "./sync/s3-object-store.ts";
import {
  InProcessEventHub,
  type EventHub,
  type MailboxEventRecord,
  type MailboxStore,
  type MarkAsSpamExecutor,
  type MoveExecutor,
  type RawEmailObjectStore,
} from "./sync/store-types.ts";
import { InMemoryMailboxStore } from "./sync/store.ts";

export type MailboxServerDeps = {
  readonly isReady?: () => boolean;
  readonly store?: MailboxStore;
  readonly objectStore?: RawEmailObjectStore;
  readonly eventHub?: EventHub;
  readonly tokenStore?: ConsumerTokenStore;
  readonly executeMove?: MoveExecutor;
  readonly executeMarkAsSpam?: MarkAsSpamExecutor;
};

export type ServerHandle = {
  readonly app: Hono;
  readonly handle: (request: Request) => Promise<Response>;
  readonly register: Registry;
};

type RouteContext = {
  readonly store: MailboxStore;
  readonly objectStore: RawEmailObjectStore;
  readonly eventHub: EventHub;
  readonly tokenStore: ConsumerTokenStore;
  readonly requestsTotal: Counter<"path" | "status">;
};

function parseNonNegativeIntParam(
  raw: string | null,
  fallback: number,
  max?: number,
): number | null {
  if (raw === null) {
    return fallback;
  }
  const trimmed = raw.trim();
  if (!/^\d+$/u.test(trimmed)) {
    return null;
  }
  const parsed = Number.parseInt(trimmed, 10);
  if (!Number.isSafeInteger(parsed) || parsed < 0) {
    return null;
  }
  return max === undefined ? parsed : Math.min(parsed, max);
}

function parseSinceSeq(request: Request): bigint | null {
  const url = new URL(request.url);
  const raw =
    url.searchParams.get("since") ??
    request.headers.get("last-event-id") ??
    "0";
  if (!/^\d+$/u.test(raw.trim())) {
    return null;
  }
  return BigInt(raw.trim());
}

function formatSseFrame(event: MailboxEventRecord): string {
  const payload = JSON.stringify(serializeEvent(event));
  return `id: ${event.eventSeq.toString()}\nevent: ${event.kind}\ndata: ${payload}\n\n`;
}

function registerJsonEventsRoute(app: Hono, ctx: RouteContext): void {
  app.get("/api/v1/events", async (c) => {
    const consumer = await verifyBearerToken(
      c.req.header("authorization"),
      ctx.tokenStore,
    );
    if (consumer === null) {
      ctx.requestsTotal.inc({ path: "/api/v1/events", status: "401" });
      return c.json(
        {
          error: "Valid consumer bearer token required",
          message: "Valid consumer bearer token required",
        },
        401,
      );
    }

    const url = new URL(c.req.url);
    const sinceSeq = parseNonNegativeIntParam(
      url.searchParams.get("sinceSeq"),
      0,
    );
    const limit = parseNonNegativeIntParam(
      url.searchParams.get("limit"),
      100,
      500,
    );
    if (sinceSeq === null || limit === null || limit === 0) {
      ctx.requestsTotal.inc({ path: "/api/v1/events", status: "400" });
      return c.json(
        { error: "Invalid sinceSeq or limit query parameter" },
        400,
      );
    }

    const page = await buildEventsPage(ctx.store, sinceSeq, limit);
    ctx.requestsTotal.inc({ path: "/api/v1/events", status: "200" });
    return c.json(page, 200);
  });
}

function registerSseEventsRoute(app: Hono, ctx: RouteContext): void {
  app.get("/v1/events", async (c) => {
    const consumer = await verifyBearerToken(
      c.req.header("authorization"),
      ctx.tokenStore,
    );
    if (consumer === null) {
      ctx.requestsTotal.inc({ path: "/v1/events", status: "401" });
      return c.json({ error: "Valid consumer bearer token required" }, 401);
    }

    const sinceSeq = parseSinceSeq(c.req.raw);
    if (sinceSeq === null) {
      ctx.requestsTotal.inc({ path: "/v1/events", status: "400" });
      return c.json({ error: "Invalid since cursor" }, 400);
    }

    const closeAfterReplay =
      new URL(c.req.url).searchParams.get("once") === "1";
    const encoder = new TextEncoder();
    const signal = c.req.raw.signal;
    let unsubscribe: (() => void) | undefined;

    const stream = new ReadableStream<Uint8Array>({
      async start(controller) {
        let lastSentSeq = sinceSeq;
        const buffered: MailboxEventRecord[] = [];
        let replaying = true;

        const emit = (event: MailboxEventRecord) => {
          if (event.eventSeq > lastSentSeq) {
            lastSentSeq = event.eventSeq;
            controller.enqueue(encoder.encode(formatSseFrame(event)));
          }
        };

        if (!closeAfterReplay) {
          unsubscribe = ctx.eventHub.subscribe((event) => {
            if (replaying) {
              buffered.push(event);
              return;
            }
            emit(event);
          });
        }

        const SSE_BACKLOG_PAGE_SIZE = 500;
        let cursor = sinceSeq;
        let hasMoreBacklog = true;
        while (hasMoreBacklog) {
          const batch = await ctx.store.listEventsSince(
            cursor,
            SSE_BACKLOG_PAGE_SIZE,
          );
          for (const event of batch) {
            emit(event);
          }
          const last = batch.at(-1);
          if (last === undefined || batch.length < SSE_BACKLOG_PAGE_SIZE) {
            hasMoreBacklog = false;
          } else {
            cursor = last.eventSeq;
          }
        }

        replaying = false;
        for (const event of buffered) {
          emit(event);
        }

        if (closeAfterReplay) {
          controller.close();
          return;
        }

        signal.addEventListener("abort", () => {
          unsubscribe?.();
          unsubscribe = undefined;
          try {
            controller.close();
          } catch (error) {
            logger.debug("mailbox_sse_stream_close_ignored", { error });
          }
        });
      },
      cancel() {
        unsubscribe?.();
        unsubscribe = undefined;
      },
    });

    ctx.requestsTotal.inc({ path: "/v1/events", status: "200" });
    return new Response(stream, {
      status: 200,
      headers: {
        "content-type": "text/event-stream; charset=utf-8",
        "cache-control": "no-cache, no-transform",
        connection: "keep-alive",
      },
    });
  });
}

function registerRawMessageRoute(app: Hono, ctx: RouteContext): void {
  app.get("/v1/messages/:id/raw", async (c) => {
    const consumer = await verifyBearerToken(
      c.req.header("authorization"),
      ctx.tokenStore,
    );
    if (consumer === null) {
      ctx.requestsTotal.inc({ path: "/v1/messages/:id/raw", status: "401" });
      return c.json({ error: "Valid consumer bearer token required" }, 401);
    }

    const messageId = c.req.param("id");
    const message = await ctx.store.getMessage(messageId);
    if (message === undefined) {
      ctx.requestsTotal.inc({ path: "/v1/messages/:id/raw", status: "404" });
      return c.json({ error: `Message ${messageId} not found` }, 404);
    }

    const rawBytes = await ctx.objectStore.getRawEmail(message.s3RawKey);
    if (rawBytes === undefined) {
      ctx.requestsTotal.inc({ path: "/v1/messages/:id/raw", status: "404" });
      return c.json({ error: "Raw RFC 5322 message not stored" }, 404);
    }

    ctx.requestsTotal.inc({ path: "/v1/messages/:id/raw", status: "200" });
    return new Response(rawBytes, {
      status: 200,
      headers: {
        "content-type": "message/rfc822",
        "cache-control": "private, max-age=300",
      },
    });
  });
}

/**
 * Builds the Hono HTTP application for mailbox:
 * - `GET /healthz` / `GET /readyz` / `GET /metrics`
 * - `ALL /trpc/*` (typed tRPC API with scoped consumer auth)
 * - `GET /api/v1/events` & `GET /v1/events?since=<eventSeq>`
 */
export function createHandler(
  isReadyOrDeps: (() => boolean) | MailboxServerDeps = () => true,
): ServerHandle {
  const deps: MailboxServerDeps =
    typeof isReadyOrDeps === "function"
      ? { isReady: isReadyOrDeps }
      : isReadyOrDeps;

  const isReady = deps.isReady ?? (() => true);
  const store = deps.store ?? new InMemoryMailboxStore();
  const objectStore = deps.objectStore ?? NOOP_RAW_EMAIL_OBJECT_STORE;
  const eventHub = deps.eventHub ?? new InProcessEventHub();
  const tokenStore = deps.tokenStore ?? new InMemoryConsumerTokenStore();

  const register = new Registry();
  register.setDefaultLabels({ service: "mailbox" });
  const requestsTotal = new Counter({
    name: "mailbox_http_requests_total",
    help: "Total HTTP requests served by mailbox",
    labelNames: ["path", "status"] as const,
    registers: [register],
  });

  const app = new Hono();
  app.get("/metrics", async () => {
    const metricsPayload = await register.metrics();
    return new Response(metricsPayload, {
      status: 200,
      headers: { "content-type": register.contentType },
    });
  });
  app.get("/healthz", (c) => {
    requestsTotal.inc({ status: "200", path: "/healthz" });
    return c.body("ok", 200, { "content-type": "text/plain; charset=utf-8" });
  });
  app.get("/readyz", (c) => {
    if (isReady()) {
      requestsTotal.inc({ status: "200", path: "/readyz" });
      return c.body("ok", 200);
    }
    requestsTotal.inc({ status: "503", path: "/readyz" });
    return c.body("not ready", 503);
  });

  app.all("/trpc/*", async (c) => {
    const consumer = await verifyBearerToken(
      c.req.header("authorization"),
      tokenStore,
    );
    const response = await fetchRequestHandler({
      endpoint: "/trpc",
      req: c.req.raw,
      router: mailboxRouter,
      createContext: () => ({
        consumer,
        store,
        eventHub,
        executeMove: deps.executeMove,
        executeMarkAsSpam: deps.executeMarkAsSpam,
      }),
    });
    requestsTotal.inc({ path: "/trpc", status: String(response.status) });
    return response;
  });

  const routeCtx: RouteContext = {
    store,
    objectStore,
    eventHub,
    tokenStore,
    requestsTotal,
  };
  registerJsonEventsRoute(app, routeCtx);
  registerSseEventsRoute(app, routeCtx);
  registerRawMessageRoute(app, routeCtx);

  app.notFound((c) => {
    requestsTotal.inc({ path: "other", status: "404" });
    return c.text("not found", 404);
  });

  return {
    app,
    handle: (request: Request) => Promise.resolve(app.fetch(request)),
    register,
  };
}

const logger = createLogger({ service: "mailbox" });

export function startServer(
  port: number,
  hostname: string,
  isReadyOrDeps?: (() => boolean) | MailboxServerDeps,
) {
  const { handle } = createHandler(isReadyOrDeps);
  const srv = Bun.serve({ port, hostname, fetch: handle });
  logger.info("mailbox_listening", { port: srv.port });
  return srv;
}
