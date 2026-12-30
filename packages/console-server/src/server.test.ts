import { tmpdir } from "node:os";
import path from "node:path";
import { TRPCError } from "@trpc/server";
import { HTTPException } from "hono/http-exception";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { createConsoleClient } from "./caller.ts";
import { identityOf } from "./context.ts";
import {
  LOOPBACK_PROXIES,
  machineToken,
  tailscaleIdentity,
  type TrustedProxies,
} from "./identity.ts";
import type { ErrorContext } from "@shepherdjerred/bugsink-config/server";
import { buildServerThemeCookie, tailnetReadOnlyCors } from "./cors.ts";
import { createConsoleServer, type RequestLogLine } from "./server.ts";
import { createConsoleTRPC, type ConsoleTRPCContext } from "./trpc.ts";

type Context = ConsoleTRPCContext & { readonly greeting: string };
const { router, publicProcedure, viewerProcedure, machineProcedure } =
  createConsoleTRPC<Context>();

const appRouter = router({
  hello: publicProcedure
    .input(z.object({ name: z.string().min(1) }))
    .query(({ ctx, input }) => `${ctx.greeting}, ${input.name}`),
  whoami: publicProcedure.query(({ ctx }) => ctx.identity),
  viewer: viewerProcedure.query(({ ctx }) => ctx.viewer.login),
  deploy: machineProcedure("deploy").mutation(({ ctx }) => ctx.machine.id),
  boom: publicProcedure.query(() => {
    throw new Error("kaboom");
  }),
  upstream: publicProcedure.query(() => {
    throw new TRPCError({ code: "BAD_GATEWAY", message: "upstream is down" });
  }),
  missing: publicProcedure.query(() => {
    throw new TRPCError({ code: "NOT_FOUND" });
  }),
  ticks: publicProcedure.subscription(async function* ticks() {
    yield 1;
    yield 2;
  }),
  forever: publicProcedure.subscription(async function* forever({ signal }) {
    yield "open";
    await new Promise((resolve) => {
      signal?.addEventListener("abort", resolve, { once: true });
    });
  }),
});
type AppRouter = typeof appRouter;

const ResultSchema = z.object({ result: z.object({ data: z.unknown() }) });
const ErrorSchema = z.object({
  error: z.object({
    data: z.object({
      code: z.string(),
      zodError: z
        .object({ fieldErrors: z.record(z.string(), z.array(z.string())) })
        .nullable(),
    }),
  }),
});

async function resultOf(
  pending: Response | Promise<Response>,
): Promise<unknown> {
  const response = await pending;
  const body: unknown = await response.json();
  return ResultSchema.parse(body).result.data;
}

async function statusOf(
  pending: Response | Promise<Response>,
): Promise<number> {
  const response = await pending;
  return response.status;
}

const clientRoot = path.join(tmpdir(), `console-server-${crypto.randomUUID()}`);
const INDEX = '<!doctype html><div id="root"></div>';
const TRUSTED = { peerAddress: "127.0.0.1" };
const UNTRUSTED = { peerAddress: "10.0.0.9" };

function harness(options?: {
  spaFallback?: boolean;
  ready?: () => Promise<boolean>;
  trustedProxies?: TrustedProxies;
}) {
  const lines: RequestLogLine[] = [];
  const reported: unknown[] = [];
  const contexts: (ErrorContext | undefined)[] = [];
  const server = createConsoleServer({
    name: "demo-app",
    port: 0,
    staticDir: clientRoot,
    ...(options?.spaFallback === undefined
      ? {}
      : { spaFallback: options.spaFallback }),
    identity: [
      machineToken({
        credentials: [
          { id: "temporal", token: "machine-secret", scopes: ["deploy"] },
          { id: "reader", token: "reader-secret", scopes: ["read"] },
        ],
      }),
      tailscaleIdentity({
        trustedProxies: options?.trustedProxies ?? LOOPBACK_PROXIES,
      }),
    ],
    trpc: {
      router: appRouter,
      createContext: (input) => ({ ...input, greeting: "hi" }),
    },
    routes: (app) => {
      app.get("/api/items/:id", async (c) => {
        const identity = await identityOf(c);
        return c.json({ id: c.req.param("id"), who: identity.kind });
      });
      app.get("/api/explode", () => {
        throw new Error("route failed");
      });
      app.get("/api/http/:status", (c) => {
        throw c.req.param("status") === "502"
          ? new HTTPException(502, { message: "upstream is down" })
          : new HTTPException(409, { message: "conflict" });
      });
    },
    health: { ready: { database: options?.ready ?? (async () => true) } },
    logging: { log: (line) => lines.push(line) },
    onError: (error, context) => {
      reported.push(error);
      contexts.push(context);
    },
  });
  return { ...server, lines, reported, contexts };
}

beforeAll(async () => {
  await Bun.write(path.join(clientRoot, "index.html"), INDEX, {
    createPath: true,
  });
  await Bun.write(path.join(clientRoot, "assets/app-abc123.js"), "export {};", {
    createPath: true,
  });
  await Bun.write(path.join(clientRoot, "robots.txt"), "User-agent: *", {
    createPath: true,
  });
});

describe("health", () => {
  it("answers liveness and readiness from the checks", async () => {
    let ready = true;
    const { app } = harness({ ready: async () => ready });
    const live = await app.request("/healthz");
    expect([live.status, await live.text()]).toEqual([200, "ok"]);
    expect(await statusOf(app.request("/readyz"))).toBe(200);
    ready = false;
    const notReady = await app.request("/readyz");
    expect([notReady.status, await notReady.text()]).toEqual([
      503,
      "not ready",
    ]);
  });

  it("treats a throwing check as not ready, logs a warning, records metrics, and skips Errors reporting", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {
      // Captured by spy assertions below.
    });
    try {
      const { app, reported } = harness({
        ready: async () => {
          throw new Error("db down");
        },
      });
      const response = await app.request("/readyz", {
        headers: { "x-request-id": "ready-req-1" },
      });
      expect([response.status, await response.text()]).toEqual([
        503,
        "not ready",
      ]);
      expect(reported).toHaveLength(0);
      expect(warn).toHaveBeenCalledTimes(1);
      const rawLine = warn.mock.calls[0]?.[0];
      expect(typeof rawLine).toBe("string");
      expect(JSON.parse(String(rawLine))).toEqual({
        level: "warn",
        message: "readiness_check_failed",
        service: "demo-app",
        requestId: "ready-req-1",
        check: "database",
        error: "db down",
      });
      const scrape = await app.request("/metrics");
      const metrics = await scrape.text();
      expect(metrics).toContain(
        'demo_app_http_request_duration_seconds_count{service="demo-app",method="GET",route="/readyz",status="503"} 1',
      );
    } finally {
      warn.mockRestore();
    }
  });
});

describe("metrics and logs", () => {
  it("labels the request histogram with method, route pattern and status", async () => {
    const { app } = harness();
    await app.request("/api/items/42");
    await app.request("/api/items/43");
    await app.request("/nope/at/all", { method: "POST" });
    const scrape = await app.request("/metrics");
    const body = await scrape.text();
    expect(body).toContain(
      'demo_app_http_request_duration_seconds_count{service="demo-app",method="GET",route="/api/items/:id",status="200"} 2',
    );
    expect(body).toContain(
      'demo_app_http_request_duration_seconds_count{service="demo-app",method="POST",route="unmatched",status="404"} 1',
    );
    expect(body).toContain("demo_app_process_cpu_seconds_total");
  });

  it("writes one structured line per request, but none for probes", async () => {
    const { app, lines } = harness();
    await app.request("/healthz");
    await app.request("/metrics");
    const response = await app.request("/api/items/7", {
      headers: { "x-request-id": "req-123" },
    });
    expect(response.headers.get("x-request-id")).toBe("req-123");
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({
      level: "info",
      message: "http_request",
      service: "demo-app",
      requestId: "req-123",
      method: "GET",
      path: "/api/items/7",
      route: "/api/items/:id",
      status: 200,
    });
    expect(lines[0]?.durationMs).toBeTypeOf("number");
  });

  it("reports an unhandled route error and answers 500 JSON", async () => {
    const { app, reported, lines } = harness();
    const response = await app.request("/api/explode");
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ error: "Internal server error" });
    expect(reported).toHaveLength(1);
    expect(lines[0]?.level).toBe("error");
  });
});

describe("what is reported", () => {
  it("reports every 5xx once with its request, and no 4xx", async () => {
    const { app, reported, contexts } = harness();
    expect(await statusOf(app.request("/api/http/502"))).toBe(502);
    expect(await statusOf(app.request("/trpc/upstream"))).toBe(502);
    expect(await statusOf(app.request("/api/http/409"))).toBe(409);
    expect(await statusOf(app.request("/trpc/missing"))).toBe(404);
    expect(reported.map(String)).toEqual([
      "Error: upstream is down",
      "TRPCError: upstream is down",
    ]);
    expect(contexts).toMatchObject([
      { service: "demo-app", route: "/api/http/:status", method: "GET" },
      { service: "demo-app", route: "/trpc/upstream", operation: "query" },
    ]);
  });

  it("reports an unavailable identity check once, with its cause", async () => {
    const cause = new Error("cluster unreachable");
    const { app, reported } = harness({
      trustedProxies: () => Promise.reject(cause),
    });
    for (const [index, requestPath] of [
      "/api/items/1",
      "/trpc/whoami",
    ].entries()) {
      expect(await statusOf(app.request(requestPath, {}, TRUSTED))).toBe(503);
      expect(reported).toHaveLength(index + 1);
      expect(reported[index]).toMatchObject({ cause });
    }
  });

  it("reports refused machines once an hour without their credential", async () => {
    const { app, reported, contexts } = harness();
    const headers = { authorization: "Bearer wrong-wrong" };
    expect(await statusOf(app.request("/api/items/1", { headers }))).toBe(401);
    expect(await statusOf(app.request("/trpc/whoami", { headers }))).toBe(401);
    // A person without a machine credential is not our misconfiguration.
    expect(await statusOf(app.request("/trpc/viewer"))).toBe(401);
    expect(reported.map(String)).toEqual([
      "Error: Machine credential rejected: machine-auth",
    ]);
    expect(contexts[0]).toMatchObject({
      operation: "machine-auth",
      route: "/api/items/:id",
    });
    expect(JSON.stringify(contexts)).not.toContain("wrong-wrong");
  });
});

describe("static files", () => {
  it("caches hashed assets forever and revalidates index.html", async () => {
    const { app } = harness();
    const asset = await app.request("/assets/app-abc123.js");
    expect(asset.status).toBe(200);
    expect(asset.headers.get("Cache-Control")).toBe(
      "public, max-age=31536000, immutable",
    );
    const root = await app.request("/");
    expect(await root.text()).toBe(INDEX);
    expect(root.headers.get("Cache-Control")).toBe("no-cache");
    const robots = await app.request("/robots.txt");
    expect(robots.headers.get("Cache-Control")).toBe("public, max-age=3600");
  });

  it("404s a missing hashed asset instead of serving the shell", async () => {
    const { app } = harness();
    expect(await statusOf(app.request("/assets/missing-000.js"))).toBe(404);
  });

  it("serves the shell for client routes, unless the app opts out", async () => {
    const spa = await harness().app.request("/settings/profile");
    expect(spa.status).toBe(200);
    expect(spa.headers.get("Cache-Control")).toBe("no-cache");
    expect(await spa.text()).toBe(INDEX);
    const noSpa = harness({ spaFallback: false });
    expect(await statusOf(noSpa.app.request("/settings/profile"))).toBe(404);
  });

  it("never serves files outside the build", async () => {
    const { app } = harness();
    const response = await app.request("/../../etc/passwd");
    expect(await response.text()).not.toContain("root:");
  });
});

describe("identity", () => {
  it("names the viewer only when the proxy peer is trusted", async () => {
    const { app } = harness();
    const headers = {
      "tailscale-user-login": "jerred@sjer.red",
      "tailscale-user-name": "Jerred",
    };
    const trusted = await app.request("/trpc/whoami", { headers }, TRUSTED);
    expect(await resultOf(trusted)).toEqual({
      kind: "viewer",
      login: "jerred@sjer.red",
      displayName: "Jerred",
    });
    const spoofed = await app.request("/trpc/whoami", { headers }, UNTRUSTED);
    expect(await resultOf(spoofed)).toEqual({
      kind: "anonymous",
    });
    const noPeer = await app.request("/trpc/whoami", { headers });
    expect(await resultOf(noPeer)).toEqual({
      kind: "anonymous",
    });
  });

  it("shares the identity with REST routes", async () => {
    const { app } = harness();
    const response = await app.request(
      "/api/items/1",
      { headers: { authorization: "Bearer reader-secret" } },
      UNTRUSTED,
    );
    expect(await response.json()).toEqual({ id: "1", who: "machine" });
  });

  it("rejects a wrong bearer token on any route", async () => {
    const { app } = harness();
    const rest = await app.request("/api/items/1", {
      headers: { authorization: "Bearer wrong" },
    });
    expect(rest.status).toBe(401);
    expect(await rest.json()).toEqual({ error: "invalid machine credential" });
    const rpc = await app.request("/trpc/whoami", {
      headers: { authorization: "Bearer wrong" },
    });
    expect(rpc.status).toBe(401);
  });
});

describe("tRPC", () => {
  it("validates input with Zod and formats the issues", async () => {
    const { app } = harness();
    const ok = await app.request(
      `/trpc/hello?input=${encodeURIComponent(JSON.stringify({ name: "Go" }))}`,
    );
    expect(await resultOf(ok)).toBe("hi, Go");
    const bad = await app.request(
      `/trpc/hello?input=${encodeURIComponent(JSON.stringify({ name: "" }))}`,
    );
    expect(bad.status).toBe(400);
    const body: unknown = await bad.json();
    const { data } = ErrorSchema.parse(body).error;
    expect(data.code).toBe("BAD_REQUEST");
    expect(data.zodError?.fieldErrors["name"]).toHaveLength(1);
  });

  it("adds an app's own fields to every error's data", async () => {
    class Refusal extends Error {}
    const custom = createConsoleTRPC<Context, { appCode: string | null }>({
      errorData: (error) => ({
        appCode: error.cause instanceof Refusal ? error.cause.message : null,
      }),
    });
    const server = createConsoleServer({
      name: "refusing-app",
      port: 0,
      trpc: {
        router: custom.router({
          refuse: custom.publicProcedure.query(() => {
            throw new Refusal("BUSY");
          }),
          hello: custom.publicProcedure
            .input(z.object({ name: z.string().min(1) }))
            .query(({ input }) => input.name),
        }),
        createContext: (input) => ({ ...input, greeting: "hi" }),
      },
    });
    const DataSchema = z.object({
      error: z.object({
        data: z.object({
          appCode: z.string().nullable(),
          zodError: z.unknown(),
        }),
      }),
    });
    const data = async (url: string) => {
      const response = await server.app.request(url);
      const body: unknown = await response.json();
      return DataSchema.parse(body).error.data;
    };
    expect(await data("/trpc/refuse")).toEqual({
      appCode: "BUSY",
      zodError: null,
    });
    const invalid = await data(
      `/trpc/hello?input=${encodeURIComponent(JSON.stringify({ name: "" }))}`,
    );
    expect(invalid.appCode).toBeNull();
    expect(invalid.zodError).not.toBeNull();
  });

  it("guards viewer and machine procedures, including the scope", async () => {
    const { app } = harness();
    const anonymous = await app.request("/trpc/viewer");
    expect(anonymous.status).toBe(401);
    const viewer = await app.request(
      "/trpc/viewer",
      { headers: { "tailscale-user-login": "jerred@sjer.red" } },
      TRUSTED,
    );
    expect(await resultOf(viewer)).toBe("jerred@sjer.red");

    const call = async (token: string) =>
      app.request("/trpc/deploy", {
        method: "POST",
        headers: {
          authorization: `Bearer ${token}`,
          "content-type": "application/json",
        },
        body: "{}",
      });
    const deployer = await call("machine-secret");
    expect(await resultOf(deployer)).toBe("temporal");
    expect(await statusOf(call("reader-secret"))).toBe(403);
  });

  it("reports an internal error once and hides its message", async () => {
    const { app, reported } = harness();
    const response = await app.request("/trpc/boom");
    expect(response.status).toBe(500);
    expect(reported).toHaveLength(1);
  });

  it("streams a subscription over SSE", async () => {
    const { app } = harness();
    const response = await app.request("/trpc/ticks", {
      headers: { accept: "text/event-stream" },
    });
    expect(response.headers.get("content-type")).toContain("text/event-stream");
    const text = await response.text();
    expect(text).toContain("data: 1");
    expect(text).toContain("data: 2");
  });
});

describe("app middleware, other hosts and the body ceiling", () => {
  const server = createConsoleServer({
    name: "hosts-app",
    port: 0,
    staticDir: clientRoot,
    trpc: {
      router: appRouter,
      createContext: (input) => ({ ...input, greeting: "hi" }),
    },
    middleware: (app) => {
      app.use(async (c, next) => {
        await next();
        c.header("x-app-header", "set");
      });
      app.use(async (c, next) =>
        c.req.header("x-gate") === "closed" ? c.text("gated", 403) : next(),
      );
    },
    otherHosts: (request) =>
      new URL(request.url).host === "content.test"
        ? () => new Response("content", { headers: { "x-only": "content" } })
        : undefined,
    maxRequestBodySize: 16,
  });

  it("runs the app's middleware before health, tRPC and files", async () => {
    for (const route of ["/healthz", "/trpc/hello?input={}", "/"]) {
      const response = await server.app.request(route, {
        headers: { "x-gate": "closed" },
      });
      expect([route, response.status]).toEqual([route, 403]);
    }
    const open = await server.app.request("/");
    expect(open.headers.get("x-app-header")).toBe("set");
  });

  it("hands a claimed host's request to its handler alone", async () => {
    const content = await server.fetch(new Request("http://content.test/"));
    expect(await content.text()).toBe("content");
    // No secure headers, no request id: the console app never saw it.
    expect(content.headers.get("x-frame-options")).toBeNull();
    expect(content.headers.get("x-request-id")).toBeNull();
    const app = await server.fetch(new Request("http://app.test/healthz"));
    expect(await app.text()).toBe("ok");
    expect(app.headers.get("x-request-id")).not.toBeNull();
  });

  it("reports failures from both the host selector and the claimed handler", async () => {
    const selectorError = new Error("selector failed");
    const handlerError = new Error("handler failed");
    const reported: unknown[] = [];
    const failing = createConsoleServer({
      name: "failing-host",
      port: 0,
      onError: (error) => reported.push(error),
      otherHosts: (request) => {
        if (new URL(request.url).hostname === "selector.test")
          throw selectorError;
        return () => Promise.reject(handlerError);
      },
    });
    for (const host of ["selector.test", "handler.test"]) {
      const response = await failing.fetch(new Request(`http://${host}/`));
      expect(response.status).toBe(500);
      expect(await response.json()).toEqual({ error: "Internal server error" });
    }
    expect(reported).toEqual([selectorError, handlerError]);
  });

  it("refuses a body over the ceiling on a real socket", async () => {
    const listening = server.start({ handleSignals: false });
    try {
      const response = await fetch(
        `http://127.0.0.1:${String(listening.port)}/trpc/hello`,
        { method: "POST", body: "x".repeat(1024) },
      );
      expect(response.status).toBe(413);
    } finally {
      await server.stop();
    }
  });
});

describe("start, the typed caller and stop", () => {
  const server = harness();
  let url = "";

  beforeAll(() => {
    const listening = server.start({ handleSignals: false });
    url = `http://127.0.0.1:${String(listening.port)}`;
  });

  afterAll(async () => {
    await server.stop();
  });

  it("calls procedures with a machine token through the typed client", async () => {
    const client = createConsoleClient<AppRouter>({
      url,
      token: "machine-secret",
    });
    await expect(client.hello.query({ name: "caller" })).resolves.toBe(
      "hi, caller",
    );
    await expect(client.deploy.mutate()).resolves.toBe("temporal");
    await expect(client.whoami.query()).resolves.toEqual({
      kind: "machine",
      id: "temporal",
      scopes: ["deploy"],
    });
  });

  it("honours a call's own abort signal beside the timeout", async () => {
    const signals: (AbortSignal | null | undefined)[] = [];
    const client = createConsoleClient<AppRouter>({
      url,
      fetch: async (input, init) => {
        signals.push(init?.signal);
        return fetch(input, init);
      },
    });
    const aborted = new AbortController();
    aborted.abort();
    await expect(
      client.hello.query({ name: "late" }, { signal: aborted.signal }),
    ).rejects.toThrow();
    await expect(client.hello.query({ name: "on time" })).resolves.toBe(
      "hi, on time",
    );
    expect(signals.at(-1)?.aborted).toBe(false);
  });

  it("trusts Tailscale headers from the loopback peer of a real socket", async () => {
    const response = await fetch(`${url}/trpc/viewer`, {
      headers: { "tailscale-user-login": "jerred@sjer.red" },
    });
    expect(await resultOf(response)).toBe("jerred@sjer.red");
  });
});

describe("graceful stop", () => {
  it("ends live subscriptions, drains, then runs onShutdown", async () => {
    let closed = false;
    const server = createConsoleServer({
      name: "drain-test",
      port: 0,
      trpc: {
        router: appRouter,
        createContext: (input) => ({ ...input, greeting: "hi" }),
      },
      onShutdown: async () => {
        closed = true;
      },
    });
    const listening = server.start({ handleSignals: false });
    const response = await fetch(
      `http://127.0.0.1:${String(listening.port)}/trpc/forever`,
      { headers: { accept: "text/event-stream" } },
    );
    const reader = response.body?.getReader();
    const first = await reader?.read();
    expect(new TextDecoder().decode(first?.value)).toContain("open");
    await server.stop();
    expect(closed).toBe(true);
    let done = false;
    while (!done) {
      const chunk = await reader?.read();
      done = chunk?.done ?? true;
    }
    expect(done).toBe(true);
  });
});

describe("trpc.maxBodyBytes", () => {
  it("refuses a body over the limit, chunked or not, and serves one under it", async () => {
    const server = createConsoleServer({
      name: "limit-test",
      port: 0,
      trpc: {
        router: appRouter,
        createContext: (input) => ({ ...input, greeting: "hi" }),
        maxBodyBytes: 1024,
      },
    });
    const send = (
      body: string | ReadableStream<Uint8Array>,
      extra: object = {},
    ) => {
      const init: RequestInit & { duplex?: "half" } = {
        method: "POST",
        headers: { "content-type": "application/json" },
        body,
        ...extra,
      };
      return server.app.request("/trpc/hello", init);
    };

    const small = await send(JSON.stringify({ name: "Go" }));
    expect(small.status).not.toBe(413);

    const sized = await send("x".repeat(2048));
    expect(sized.status).toBe(413);

    const chunk = new TextEncoder().encode("x".repeat(512));
    let sent = 0;
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (sent === 8) {
          controller.close();
          return;
        }
        sent += 1;
        controller.enqueue(chunk);
      },
    });
    const chunked = await send(stream, { duplex: "half" });
    expect(chunked.status).toBe(413);
  });
});

describe("POST /api/theme and tailnetReadOnlyCors", () => {
  it("refreshes the shared ops-theme domain cookie on tailnet hosts and expires on system", async () => {
    const { app } = harness();
    const dark = await app.request("/api/theme", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-forwarded-host": "hub.tailnet-1a49.ts.net",
        "x-forwarded-proto": "https",
      },
      body: JSON.stringify({ theme: "dark" }),
    });
    expect(dark.status).toBe(200);
    expect(await dark.json()).toEqual({ ok: true, theme: "dark" });
    expect(dark.headers.get("set-cookie")).toBe(
      "ops-theme=dark; Domain=tailnet-1a49.ts.net; Path=/; Max-Age=31536000; SameSite=Lax; Secure",
    );

    const system = await app.request("/api/theme", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        host: "tracker.tailnet-1a49.ts.net",
      },
      body: JSON.stringify({ theme: "system" }),
    });
    expect(system.status).toBe(200);
    expect(system.headers.get("set-cookie")).toBe(
      "ops-theme=; Domain=tailnet-1a49.ts.net; Path=/; Max-Age=0; SameSite=Lax; Secure",
    );

    const local = buildServerThemeCookie({
      theme: "light",
      hostname: "localhost:5173",
      secure: false,
    });
    expect(local).toBe(
      "ops-theme=light; Path=/; Max-Age=31536000; SameSite=Lax",
    );

    const invalid = await app.request("/api/theme", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ theme: "neon" }),
    });
    expect(invalid.status).toBe(400);
  });

  it("allows only exact APP_HOSTS origins on GET/OPTIONS and never sets credentials or write CORS", async () => {
    const server = createConsoleServer({
      name: "cors-test",
      port: 0,
      routes: (app) => {
        app.use(
          "/api/v1/search",
          tailnetReadOnlyCors({
            hub: "https://hub.tailnet-1a49.ts.net",
            tracker: "https://tracker.tailnet-1a49.ts.net",
          }),
        );
        app.get("/api/v1/search", (c) => c.json({ results: [] }));
        app.post("/api/v1/search", (c) => c.json({ ok: true }));
      },
    });

    // Allowed GET
    const okGet = await server.app.request("/api/v1/search", {
      headers: { origin: "https://tracker.tailnet-1a49.ts.net" },
    });
    expect(okGet.status).toBe(200);
    expect(okGet.headers.get("access-control-allow-origin")).toBe(
      "https://tracker.tailnet-1a49.ts.net",
    );
    expect(okGet.headers.get("vary")).toContain("Origin");
    expect(okGet.headers.get("access-control-allow-credentials")).toBeNull();

    // Disallowed GET
    const badGet = await server.app.request("/api/v1/search", {
      headers: { origin: "https://evil.example.com" },
    });
    expect(badGet.status).toBe(200);
    expect(badGet.headers.get("access-control-allow-origin")).toBeNull();
    expect(badGet.headers.get("vary")).toContain("Origin");

    // Allowed OPTIONS preflight
    const okOpt = await server.app.request("/api/v1/search", {
      method: "OPTIONS",
      headers: { origin: "https://tracker.tailnet-1a49.ts.net" },
    });
    expect(okOpt.status).toBe(204);
    expect(okOpt.headers.get("access-control-allow-methods")).toBe(
      "GET, OPTIONS",
    );
    expect(okOpt.headers.get("access-control-allow-credentials")).toBeNull();

    // Disallowed OPTIONS preflight
    const badOpt = await server.app.request("/api/v1/search", {
      method: "OPTIONS",
      headers: { origin: "https://evil.example.com" },
    });
    expect(badOpt.status).toBe(403);
    expect(badOpt.headers.get("access-control-allow-origin")).toBeNull();

    // POST never receives CORS headers even from an allowlisted origin
    const postRes = await server.app.request("/api/v1/search", {
      method: "POST",
      headers: { origin: "https://tracker.tailnet-1a49.ts.net" },
    });
    expect(postRes.headers.get("access-control-allow-origin")).toBeNull();
  });
});
