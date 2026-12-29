import { CONSOLES } from "@shepherdjerred/ops-model/surfaces/console-telemetry-catalog.ts";
import { describe, expect, it } from "vitest";
import { buildSitesCatalog } from "#domain/sites-config.ts";
import { createInMemoryAnalyticsRepository } from "#infrastructure/memory/in-memory-repository.ts";
import {
  CONSOLE_TELEMETRY_PATH,
  MAX_CONSOLE_TELEMETRY_BODY_BYTES,
} from "#shared/console-telemetry.ts";
import { createAdminServer } from "./admin-app.ts";
import { createConsoleLimiters } from "./console-telemetry-route.ts";
import { createIngestApp } from "./ingest-app.ts";

const ORIGIN = CONSOLES[0].origin;
const CLIENT_ID = "6f1b2f0e-54a5-4a0e-9d0b-0d9a3c1f7e21";
const HUMAN_UA =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36";

function routeView(overrides: Readonly<Record<string, unknown>> = {}) {
  return {
    event: "console_route_view",
    id: crypto.randomUUID(),
    ageMs: 0,
    route: "/",
    view: "load",
    outcome: "usable",
    durationMs: 1200,
    ...overrides,
  };
}

function slowCall(overrides: Readonly<Record<string, unknown>> = {}) {
  return {
    event: "console_api_slow",
    id: crypto.randomUUID(),
    ageMs: 0,
    route: "/",
    procedure: "overview.workspaces",
    outcome: "ok",
    durationMs: 47_000,
    batchSize: 3,
    optional: false,
    ...overrides,
  };
}

function setup(
  options: {
    readonly enabled?: boolean;
    readonly dailyRowLimit?: number;
  } = {},
) {
  const repo = createInMemoryAnalyticsRepository();
  const server = createAdminServer({
    repo,
    consoleCaptureEnabled: () => Promise.resolve(options.enabled ?? true),
    consoleLimiterFor: createConsoleLimiters(options.dailyRowLimit),
  });
  const send = (
    body: unknown,
    headers: Readonly<Record<string, string>> = {},
  ) =>
    server.app.request(CONSOLE_TELEMETRY_PATH, {
      method: "POST",
      headers: {
        Origin: ORIGIN,
        "Content-Type": "application/json",
        "User-Agent": HUMAN_UA,
        ...headers,
      },
      body: typeof body === "string" ? body : JSON.stringify(body),
    });
  const stored = () => repo.getConsoleLatency(7, new Date(Date.now() + 1000));
  return { repo, server, send, stored };
}

const NO_ROWS = { rows: [], totalGroups: 0, totalEvents: 0 };
const NOTHING = { routes: NO_ROWS, slowCalls: NO_ROWS };
const HOUR_MS = 3_600_000;

function issueCount(reason: string, count: number): RegExp {
  return new RegExp(
    `^analytics_console_telemetry_issues_total\\{[^}]*console="test-engine",reason="${reason}"[^}]*\\} ${String(count)}$`,
    "mu",
  );
}

describe("console telemetry endpoint", () => {
  it("stores both events under the console the Origin belongs to", async () => {
    const { send, stored } = setup();
    const response = await send({
      clientId: CLIENT_ID,
      events: [routeView(), slowCall()],
    });
    expect(response.status).toBe(204);
    expect(response.headers.get("Access-Control-Allow-Origin")).toBe(ORIGIN);
    const latency = await stored();
    expect(latency.routes.rows).toEqual([
      expect.objectContaining({
        console: "test-engine",
        route: "/",
        view: "load",
        device: "desktop",
        usable: 1,
        p50Ms: 1200,
      }),
    ]);
    expect(latency.slowCalls.rows).toEqual([
      expect.objectContaining({
        console: "test-engine",
        procedure: "overview.workspaces",
        route: "/",
        calls: 1,
        slowestMs: 47_000,
        optional: false,
      }),
    ]);
  });

  it("stores a raw URL or an unlisted procedure as unknown", async () => {
    const { server, send, stored } = setup();
    const response = await send({
      clientId: CLIENT_ID,
      events: [
        routeView({ route: "/runs/12345?q=private" }),
        slowCall({
          route: `${ORIGIN}/runs/12345`,
          procedure: "users.byEmail",
        }),
      ],
    });
    expect(response.status).toBe(204);
    const latency = await stored();
    expect(latency.routes.rows.map((row) => row.route)).toEqual(["unknown"]);
    expect(
      latency.slowCalls.rows.map((row) => [row.route, row.procedure]),
    ).toEqual([["unknown", "unknown"]]);
    expect(JSON.stringify(latency)).not.toMatch(/12345|private|byEmail/u);
    const metrics = await server.registry.metrics();
    expect(metrics).toMatch(issueCount("unknown_route", 2));
    expect(metrics).toMatch(issueCount("unknown_procedure", 1));
  });

  it.each([
    ["an extra event field", { events: [routeView({ url: "/runs/secret" })] }],
    ["an extra request field", { events: [routeView()], user: "secret" }],
    ["a console the page claims", { events: [routeView()], console: "hub" }],
    ["another event", { events: [routeView({ event: "$pageview" })] }],
    [
      "a client ID that is not a UUID",
      { clientId: "secret", events: [routeView()] },
    ],
    ["a call that is not slow", { events: [slowCall({ durationMs: 499 })] }],
    ["no events", { events: [] }],
    ["51 events", { events: Array.from({ length: 51 }, () => routeView()) }],
    [
      "a version 1 client ID",
      {
        clientId: "6f1b2f0e-54a5-1a0e-9d0b-0d9a3c1f7e21",
        events: [routeView()],
      },
    ],
    [
      "an event older than a day",
      { events: [routeView({ ageMs: 24 * HOUR_MS + 1 })] },
    ],
    ["an event from the future", { events: [routeView({ ageMs: -1 })] }],
    ["a negative duration", { events: [routeView({ durationMs: -1 })] }],
    [
      "a route over 128 characters",
      { events: [routeView({ route: "r".repeat(129) })] },
    ],
    [
      "a procedure over 128 characters",
      { events: [slowCall({ procedure: "p".repeat(129) })] },
    ],
    [
      "a call batched with 100 others",
      { events: [slowCall({ batchSize: 101 })] },
    ],
  ])("rejects %s without repeating it", async (_name, body) => {
    const { send, stored } = setup();
    const response = await send({ clientId: CLIENT_ID, ...body });
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: "invalid_payload" });
    expect(await stored()).toEqual(NOTHING);
  });
});

describe("console telemetry limits", () => {
  it("accepts every value at its limit", async () => {
    const { send, stored } = setup();
    const response = await send({
      clientId: CLIENT_ID,
      events: [
        ...Array.from({ length: 48 }, () => routeView({ durationMs: 0 })),
        routeView({ ageMs: 24 * HOUR_MS, route: "r".repeat(128) }),
        slowCall({
          durationMs: 500,
          batchSize: 100,
          procedure: "p".repeat(128),
        }),
      ],
    });
    expect(response.status).toBe(204);
    const { routes, slowCalls } = await stored();
    expect(routes.totalEvents + slowCalls.totalEvents).toBe(50);
  });

  it("drops only the bad events and counts why", async () => {
    const { server, send, stored } = setup();
    const response = await send({
      clientId: CLIENT_ID,
      events: [
        routeView({ url: "/runs/secret" }),
        routeView({ ageMs: 25 * HOUR_MS }),
        "not an event",
        routeView(),
      ],
    });
    expect(response.status).toBe(204);
    const { routes } = await stored();
    expect(routes.totalEvents).toBe(1);
    const metrics = await server.registry.metrics();
    for (const reason of ["extra_field", "too_old", "invalid"]) {
      expect(metrics).toMatch(issueCount(reason, 1));
    }
  });

  it("keeps a wait over an hour, stored as an hour and marked", async () => {
    const { send, stored } = setup();
    await send({
      clientId: CLIENT_ID,
      events: [
        routeView({ outcome: "abandoned", durationMs: HOUR_MS + 1 }),
        routeView({ durationMs: HOUR_MS }),
      ],
    });
    const { routes } = await stored();
    expect(routes.rows).toEqual([
      expect.objectContaining({ slowestMs: HOUR_MS, capped: 1, abandoned: 1 }),
    ]);
  });

  it("refuses a missing or foreign Origin, also on preflight", async () => {
    const { server, send, stored } = setup();
    const body = { clientId: CLIENT_ID, events: [routeView()] };
    const foreign = await send(body, { Origin: "https://evil.example.com" });
    expect(foreign.status).toBe(403);
    expect(foreign.headers.get("Access-Control-Allow-Origin")).toBeNull();
    const missing = await server.app.request(CONSOLE_TELEMETRY_PATH, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    expect(missing.status).toBe(403);
    for (const [origin, status] of [
      ["https://evil.example.com", 403],
      [ORIGIN, 204],
    ] as const) {
      const preflight = await server.app.request(CONSOLE_TELEMETRY_PATH, {
        method: "OPTIONS",
        headers: { Origin: origin },
      });
      expect(preflight.status).toBe(status);
    }
    expect(await stored()).toEqual(NOTHING);
  });

  it("caps the body, the media type and the rate", async () => {
    const { send, stored } = setup({ dailyRowLimit: 1 });
    const oversized = await send(
      " ".repeat(MAX_CONSOLE_TELEMETRY_BODY_BYTES + 1),
    );
    expect(oversized.status).toBe(413);
    const form = await send("a=b", {
      "Content-Type": "application/x-www-form-urlencoded",
    });
    expect(form.status).toBe(415);
    const limited = await send({
      clientId: CLIENT_ID,
      events: [routeView(), routeView()],
    });
    expect(limited.status).toBe(429);
    expect(limited.headers.get("Retry-After")).toMatch(/^\d+$/u);
    expect(await stored()).toEqual(NOTHING);
  });

  it("answers 204 and stores nothing when the flag is off or a bot calls", async () => {
    const body = { clientId: CLIENT_ID, events: [routeView()] };
    const off = setup({ enabled: false });
    for (const sent of [body, "not json"]) {
      const response = await off.send(sent);
      expect(response.status).toBe(204);
    }
    expect(await off.stored()).toEqual(NOTHING);

    const on = setup();
    const bot = await on.send(body, { "User-Agent": "Googlebot/2.1" });
    expect(bot.status).toBe(204);
    expect(await on.stored()).toEqual(NOTHING);
  });

  it("stores a resent batch once and accepts a beacon", async () => {
    const { send, stored } = setup();
    const body = { clientId: CLIENT_ID, events: [routeView()] };
    await send(body, { "Content-Type": "text/plain;charset=UTF-8" });
    await send(body);
    const { routes } = await stored();
    expect(routes.totalEvents).toBe(1);
  });

  it("gives each console its own daily limit", () => {
    const limiterFor = createConsoleLimiters(1);
    const use = (consoleId: string) =>
      limiterFor(consoleId).consume({ ip: "100.64.0.1", eventCount: 1 })
        .allowed;
    expect([use("looping"), use("looping"), use("quiet")]).toEqual([
      true,
      false,
      true,
    ]);
  });

  it("does not reach web analytics or create a person", async () => {
    const { repo, send } = setup();
    await send({ clientId: CLIENT_ID, events: [routeView(), slowCall()] });
    const live = await repo.getLiveEvents({ stage: "all", limit: 50 });
    expect(live.items).toEqual([]);
    const overview = await repo.getOverview({ days: 7, stage: "all" });
    expect(overview.totals.uniqueVisitorsWindow).toBe(0);
  });

  it("is not served by the public listener, which cannot store console events", async () => {
    const repo = createInMemoryAnalyticsRepository();
    const app = createIngestApp({
      repo,
      catalog: buildSitesCatalog({
        sites: [{ key: "sjer-red", hostname: "sjer.red" }],
      }),
    });
    const body = JSON.stringify({
      clientId: CLIENT_ID,
      events: [routeView()],
    });
    for (const method of ["POST", "OPTIONS"]) {
      const response = await app.request(CONSOLE_TELEMETRY_PATH, {
        method,
        headers: { Origin: ORIGIN, "Content-Type": "application/json" },
        ...(method === "POST" ? { body } : {}),
      });
      expect(response.status).toBe(404);
    }
    await app.request("/v1/capture", {
      method: "POST",
      headers: { "Content-Type": "application/json", "User-Agent": HUMAN_UA },
      body: JSON.stringify({
        event: "console_route_view",
        distinctId: "visitor",
        siteKey: "sjer-red",
        properties: { console: "test-engine", route: "/" },
      }),
    });
    expect(await repo.getConsoleLatency(7)).toEqual(NOTHING);
  });
});
