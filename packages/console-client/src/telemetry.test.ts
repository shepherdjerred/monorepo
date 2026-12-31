import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  type AnyRouter,
} from "@tanstack/react-router";
import { createTRPCClient, routerType, TRPCClientError } from "@trpc/client";
import { initTRPC } from "@trpc/server";
import { observable } from "@trpc/server/observable";
import { afterEach, expect, test, vi } from "vitest";
import { z } from "zod";
import {
  attachConsoleRouterAnalytics,
  initConsoleAnalytics,
  type ConsoleAnalyticsHandle,
} from "./telemetry.ts";
import { createConsoleTelemetryLink } from "./telemetry-trpc.ts";

const TEST_ENGINE_ORIGIN = "https://tests.tailnet-1a49.ts.net";
const UUID_V4_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;

const ParsedBatchSchema = z.object({
  clientId: z.string(),
  events: z.array(z.record(z.string(), z.unknown())),
});
type ParsedBatch = z.infer<typeof ParsedBatchSchema>;

function parseBatch(body: string): ParsedBatch {
  return ParsedBatchSchema.parse(JSON.parse(body));
}

function createTestRouter(initialPath = "/") {
  const rootRoute = createRootRoute({ component: Outlet });
  const indexRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/",
    component: () => null,
  });
  const runDetailRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/runs/$runId",
    component: () => null,
  });
  const brokenRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/broken",
    loader: () => {
      throw new Error("boom");
    },
    component: () => null,
  });
  return createRouter({
    routeTree: rootRoute.addChildren([indexRoute, runDetailRoute, brokenRoute]),
    history: createMemoryHistory({ initialEntries: [initialPath] }),
  });
}

async function resolveCurrent(router: AnyRouter, pathChanged = true) {
  const fromLocation = router.state.location;
  await router.load();
  router.emit({
    type: "onResolved",
    fromLocation,
    toLocation: router.state.location,
    pathChanged,
    hrefChanged: pathChanged,
    hashChanged: false,
  });
}

let handle: ConsoleAnalyticsHandle | undefined;

function startTestEngineAnalytics(options: {
  readonly now?: () => number;
  readonly monotonicNow: () => number;
}): {
  readonly batches: ParsedBatch[];
  readonly session: ConsoleAnalyticsHandle;
} {
  const batches: ParsedBatch[] = [];
  const session = initConsoleAnalytics({
    service: "test-engine",
    production: true,
    origin: TEST_ENGINE_ORIGIN,
    ...(options.now === undefined ? {} : { now: options.now }),
    monotonicNow: options.monotonicNow,
    flushDelayMs: 60_000,
    send: (_endpoint, body) => {
      batches.push(parseBatch(body));
    },
  });
  handle = session;
  return { batches, session };
}

afterEach(() => {
  handle?.dispose();
  handle = undefined;
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

test("stays inactive outside production or off the canonical origin", () => {
  const sent: string[] = [];
  const nonProd = initConsoleAnalytics({
    service: "test-engine",
    production: false,
    origin: TEST_ENGINE_ORIGIN,
    send: (_endpoint, body) => sent.push(body),
  });
  expect(nonProd.active).toBe(false);

  const local = initConsoleAnalytics({
    service: "test-engine",
    production: true,
    origin: "http://localhost:5173",
    send: (_endpoint, body) => sent.push(body),
  });
  expect(local.active).toBe(false);
  expect(sent).toEqual([]);
});

test("records route load and navigation using route patterns instead of raw URLs", async () => {
  let clock = 1_700_000_000_000;
  let mono = 120;
  const { batches, session } = startTestEngineAnalytics({
    now: () => clock,
    monotonicNow: () => mono,
  });
  expect(session.active).toBe(true);

  const router = createTestRouter("/runs/secret-id-12345?q=private");
  const detach = attachConsoleRouterAnalytics(router);
  try {
    await resolveCurrent(router);

    mono = 350;
    clock += 230;
    router.history.push("/");
    const loadPromise = router.load();
    mono = 410;
    await loadPromise;
    router.emit({
      type: "onResolved",
      fromLocation: router.state.location,
      toLocation: router.state.location,
      pathChanged: true,
      hrefChanged: true,
      hashChanged: false,
    });

    clock += 50;
    session.flush();
  } finally {
    detach();
  }

  expect(batches).toHaveLength(1);
  const batch = batches[0];
  expect(batch?.clientId).toMatch(UUID_V4_RE);
  expect(batch?.events).toHaveLength(2);
  expect(batch?.events[0]).toMatchObject({
    event: "console_route_view",
    route: "/runs/$runId",
    view: "load",
    outcome: "usable",
    durationMs: 120,
    ageMs: 280,
  });
  expect(batch?.events[0]?.["id"]).toMatch(UUID_V4_RE);
  expect(batch?.events[1]).toMatchObject({
    event: "console_route_view",
    route: "/",
    view: "navigate",
    outcome: "usable",
    durationMs: 60,
    ageMs: 50,
  });
  expect(JSON.stringify(batches)).not.toMatch(/secret-id-12345|private/u);
});

test("records route errors and abandoned navigations", async () => {
  let mono = 85;
  const { batches, session } = startTestEngineAnalytics({
    monotonicNow: () => mono,
  });

  const router = createTestRouter("/broken");
  const detach = attachConsoleRouterAnalytics(router);
  try {
    await resolveCurrent(router);

    mono = 200;
    router.emit({
      type: "onBeforeLoad",
      fromLocation: router.state.location,
      toLocation: router.state.location,
      pathChanged: true,
      hrefChanged: true,
      hashChanged: false,
    });
    mono = 450;
    router.emit({
      type: "onBeforeLoad",
      fromLocation: router.state.location,
      toLocation: router.state.location,
      pathChanged: true,
      hrefChanged: true,
      hashChanged: false,
    });
    session.flush();
  } finally {
    detach();
  }

  expect(batches[0]?.events).toHaveLength(2);
  expect(batches[0]?.events[0]).toMatchObject({
    event: "console_route_view",
    route: "/broken",
    view: "load",
    outcome: "error",
    durationMs: 85,
  });
  expect(batches[0]?.events[1]).toMatchObject({
    event: "console_route_view",
    route: "/broken",
    view: "navigate",
    outcome: "abandoned",
    durationMs: 250,
  });
});

test("records slow tRPC calls (>= 500 ms) with batch size and ignores fast calls", async () => {
  let mono = 100;
  const { batches, session } = startTestEngineAnalytics({
    monotonicNow: () => mono,
  });

  const router = createTestRouter("/");
  const detach = attachConsoleRouterAnalytics(router);
  await resolveCurrent(router);
  session.flush();
  batches.length = 0;

  const t = initTRPC.create();
  const fakeRouter = t.router({
    overview: t.router({
      workspaces: t.procedure.query(() => "slow"),
    }),
    fast: t.router({
      ping: t.procedure.query(() => "ok"),
    }),
    runs: t.router({
      detail: t.procedure.query(() => "err"),
    }),
  });
  type FakeRouter = typeof fakeRouter;
  const client = createTRPCClient({
    router: routerType<FakeRouter>(),
    links: [
      createConsoleTelemetryLink<FakeRouter>({ batched: true }),
      () =>
        ({ op }) =>
          observable((observer) => {
            queueMicrotask(() => {
              if (op.path === "fast.ping") {
                mono += 120;
                observer.next({ result: { data: "ok" } });
                observer.complete();
              } else if (op.path === "overview.workspaces") {
                mono += 750;
                observer.next({ result: { data: "slow" } });
                observer.complete();
              } else {
                mono += 600;
                observer.error(TRPCClientError.from(new Error("db timeout")));
              }
            });
          }),
    ],
  });

  await client.fast.ping.query();

  const started = mono;
  const batchResults = await Promise.allSettled([
    client.overview.workspaces.query(),
    client.runs.detail.query(),
  ]);
  expect(batchResults[0]?.status).toBe("fulfilled");
  expect(batchResults[1]?.status).toBe("rejected");
  expect(mono).toBeGreaterThan(started);

  detach();
  session.flush();

  expect(batches).toHaveLength(1);
  expect(batches[0]?.events).toHaveLength(2);
  expect(batches[0]?.events[0]).toMatchObject({
    event: "console_api_slow",
    route: "/",
    procedure: "overview.workspaces",
    outcome: "ok",
    durationMs: 750,
    batchSize: 2,
    optional: false,
  });
  expect(batches[0]?.events[1]).toMatchObject({
    event: "console_api_slow",
    route: "/",
    procedure: "runs.detail",
    outcome: "error",
    durationMs: 1350,
    batchSize: 2,
    optional: false,
  });
});

test("prefers sendBeacon and falls back to keepalive fetch without throwing", async () => {
  const sendBeacon = vi.fn().mockReturnValue(false);
  const fetchMock = vi.fn().mockRejectedValue(new Error("network offline"));
  vi.stubGlobal("navigator", { sendBeacon });
  vi.stubGlobal("fetch", fetchMock);

  handle = initConsoleAnalytics({
    service: "delivery",
    production: true,
    origin: "https://delivery.tailnet-1a49.ts.net",
    flushDelayMs: 60_000,
  });

  const router = createTestRouter("/");
  const detach = attachConsoleRouterAnalytics(router);
  await resolveCurrent(router);
  expect(() => handle?.flush()).not.toThrow();
  detach();

  expect(sendBeacon).toHaveBeenCalledOnce();
  expect(sendBeacon.mock.calls[0]?.[0]).toBe(
    "https://analytics.tailnet-1a49.ts.net/api/v1/console-telemetry",
  );
  expect(fetchMock).toHaveBeenCalledOnce();
  expect(fetchMock.mock.calls[0]?.[1]).toMatchObject({
    method: "POST",
    keepalive: true,
    mode: "cors",
    credentials: "omit",
    headers: { "Content-Type": "text/plain;charset=UTF-8" },
  });
});
