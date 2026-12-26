import { FleetOverviewSchema } from "@shepherdjerred/browser/fleet-contract";
import { Hono } from "hono";
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { mountModules } from "#server/platform/module";
import type { HubProxyUpstreamConfig } from "#server/platform/upstream-proxy";

import { createFixtureBrowserServerModule } from "./fixtures.ts";
import {
  createBrowserServerModule,
  resolveBrowserUpstreamConfig,
} from "./server.ts";

const BROWSER_ORIGIN = "http://browser.browser.svc.cluster.local:7490";

function buildBrowserProxyApp(options?: {
  readonly authError?: 401 | 403;
  readonly response?: Response;
}) {
  const upstreamResponse =
    options?.response ??
    Response.json([{ result: { data: { hosts: [], recentEvents: [] } } }]);
  const fetchSpy = vi.fn<NonNullable<HubProxyUpstreamConfig["fetch"]>>(() =>
    Promise.resolve(upstreamResponse),
  );
  const server = new Hono();
  server.get("/readyz", (c) => c.json({ status: "ok" }));
  mountModules(server, [
    createBrowserServerModule({
      origin: BROWSER_ORIGIN,
      token: "browser-hub-token",
      authorize: () =>
        Promise.resolve(
          options?.authError === undefined
            ? null
            : { status: options.authError, error: "operator not authorized" },
        ),
      fetch: fetchSpy,
    }),
  ]);
  return { server, fetchSpy };
}

describe("Browsers Hub failure reports", () => {
  it("reads failure reports but never files one", async () => {
    const { server, fetchSpy } = buildBrowserProxyApp();
    for (const procedure of ["reports.list", "reports.get"]) {
      const res = await server.request(`/api/browsers/trpc/${procedure}`);
      expect(res.status).toBe(200);
    }
    const created = await server.request("/api/browsers/trpc/reports.create", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    });
    expect(created.status).toBe(404);
    expect(fetchSpy).toHaveBeenCalledTimes(2);
  });
});

describe("Browsers Hub proxy", () => {
  it("forwards authorized batched tRPC reads with the Hub token and no-store headers", async () => {
    const { server, fetchSpy } = buildBrowserProxyApp();
    const res = await server.request(
      "/api/browsers/trpc/fleet.overview,status?batch=1&input=%7B%7D",
      { headers: { authorization: "Bearer untrusted", cookie: "sid=1" } },
    );
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const [targetUrl, init] = fetchSpy.mock.calls[0] ?? [];
    expect(targetUrl?.href).toBe(
      `${BROWSER_ORIGIN}/trpc/fleet.overview,status?batch=1&input=%7B%7D`,
    );
    expect(init).toMatchObject({
      method: "GET",
      redirect: "error",
      headers: {
        accept: "application/json",
        authorization: "Bearer browser-hub-token",
      },
    });
  });

  it("forwards authorized operator control mutations over POST", async () => {
    const { server, fetchSpy } = buildBrowserProxyApp();
    const body = JSON.stringify({ 0: { sessionId: "sess-1" } });
    const res = await server.request(
      "/api/browsers/trpc/sessions.revoke?batch=1",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body,
      },
    );
    expect(res.status).toBe(200);
    expect(fetchSpy).toHaveBeenCalledWith(
      new URL(`${BROWSER_ORIGIN}/trpc/sessions.revoke?batch=1`),
      expect.objectContaining({
        method: "POST",
        body,
        headers: {
          accept: "application/json",
          authorization: "Bearer browser-hub-token",
          "content-type": "application/json",
        },
      }),
    );
  });

  it("blocks unauthorized callers before hitting upstream", async () => {
    const { server, fetchSpy } = buildBrowserProxyApp({ authError: 403 });
    const res = await server.request("/api/browsers/trpc/fleet.overview");
    expect(res.status).toBe(403);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("authorizes the original request when the body has no declared length", async () => {
    const authorized: Request[] = [];
    const fetchSpy = vi.fn<NonNullable<HubProxyUpstreamConfig["fetch"]>>(() =>
      Promise.resolve(Response.json([{ result: { data: true } }])),
    );
    const server = new Hono();
    mountModules(server, [
      createBrowserServerModule({
        origin: BROWSER_ORIGIN,
        token: "browser-hub-token",
        authorize: (request) => {
          authorized.push(request);
          return Promise.resolve(null);
        },
        fetch: fetchSpy,
      }),
    ]);
    const body = JSON.stringify({ 0: { sessionId: "sess-1" } });
    const request = new Request(
      "http://hub/api/browsers/trpc/sessions.revoke?batch=1",
      {
        method: "POST",
        headers: { "transfer-encoding": "chunked" },
        body: new Blob([body]).stream(),
      },
    );
    const res = await server.request(request);
    expect(res.status).toBe(200);
    expect(authorized).toHaveLength(1);
    expect(authorized[0]).toBe(request);
    expect(fetchSpy.mock.calls[0]?.[1]).toMatchObject({ body });
  });

  it("rejects an oversized write without forwarding it", async () => {
    const { server, fetchSpy } = buildBrowserProxyApp();
    const res = await server.request("/api/browsers/trpc/sessions.revoke", {
      method: "POST",
      body: "x".repeat(64 * 1024 + 1),
    });
    expect(res.status).toBe(413);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("passes a mixed-result tRPC batch through", async () => {
    const { server } = buildBrowserProxyApp({
      response: Response.json([{ result: { data: true } }, { error: {} }], {
        status: 207,
      }),
    });
    const res = await server.request(
      "/api/browsers/trpc/sessions.revoke,tabs.close?batch=1",
      { method: "POST", body: "{}" },
    );
    expect(res.status).toBe(207);
  });

  it("keeps fixture ownership consistent across tab close and profile stop", async () => {
    const server = new Hono();
    mountModules(server, [createFixtureBrowserServerModule()]);
    const mutate = async (procedure: string, input: unknown) => {
      const res = await server.request(`/api/browsers/trpc/${procedure}`, {
        method: "POST",
        body: JSON.stringify(input),
      });
      return res.json();
    };
    const cluster = async () => {
      const res = await server.request("/api/browsers/trpc/fleet.overview");
      const { result } = z
        .object({ result: z.object({ data: FleetOverviewSchema }) })
        .parse(await res.json());
      return result.data.hosts.find((h) => h.host === "browser-cluster");
    };

    expect(await mutate("tabs.close", { tabId: "tab-cluster-1" })).toEqual({
      result: { data: true },
    });
    expect(await mutate("tabs.close", { tabId: "tab-cluster-1" })).toEqual({
      result: { data: false },
    });
    const closed = await cluster();
    expect(
      closed?.sessions.find((s) => s.id === "sess-streambot-01")?.tabIds,
    ).toEqual([]);

    await mutate("profiles.stop", { name: "default" });
    const stopped = await cluster();
    expect(stopped?.tabs.map((t) => t.id)).toEqual(["tab-cluster-2"]);
    expect(stopped?.profiles[0]).toMatchObject({
      running: false,
      sessionId: null,
      tabCount: 0,
    });
  });

  it("rejects arbitrary browser execution procedures at the Hub boundary", async () => {
    const { server, fetchSpy } = buildBrowserProxyApp();
    for (const [method, path] of [
      ["POST", "/api/browsers/trpc/tabs.evaluate"],
      ["POST", "/api/browsers/trpc/tabs.open"],
      ["POST", "/api/browsers/trpc/fleet.heartbeat"],
      ["GET", "/api/browsers/trpc/sessions.revoke"],
    ] as const) {
      const res = await server.request(path, {
        method,
        ...(method === "POST" ? { body: "{}" } : {}),
      });
      expect(res.status).toBe(404);
    }
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("rejects unexpected non-JSON upstream responses with 502", async () => {
    const { server } = buildBrowserProxyApp({
      response: new Response("<html>bad</html>", {
        headers: { "content-type": "text/html" },
      }),
    });
    const res = await server.request("/api/browsers/trpc/fleet.overview");
    expect(res.status).toBe(502);
    await expect(res.json()).resolves.toEqual({
      error: "Browsers is currently unavailable",
    });
  });

  it("returns 503 when unconfigured and keeps core Hub readyz healthy", async () => {
    const server = new Hono();
    server.get("/readyz", (c) => c.json({ status: "ok" }));
    mountModules(server, [createBrowserServerModule(null)]);

    const listRes = await server.request("/api/browsers/trpc/fleet.overview");
    const readyBrowsers = await server.request("/readyz/browsers");
    const readyCore = await server.request("/readyz");
    expect(listRes.status).toBe(503);
    expect(readyBrowsers.status).toBe(503);
    expect(readyCore.status).toBe(200);
  });

  it("resolves BROWSER_* config with AGENTS_* fallback and returns null when incomplete", () => {
    expect(resolveBrowserUpstreamConfig({})).toBeNull();
    expect(
      resolveBrowserUpstreamConfig({
        BROWSER_INTERNAL_URL: BROWSER_ORIGIN,
        BROWSER_HUB_TOKEN: "b".repeat(32),
        AGENTS_INGRESS_IDENTITY_DIR: "/var/run/agents",
        AGENTS_OPERATOR_LOGINS: "jerred@example.com",
      }),
    ).toEqual({
      origin: BROWSER_ORIGIN,
      token: "b".repeat(32),
      identityDirectory: "/var/run/agents",
      operatorLogins: ["jerred@example.com"],
    });
  });
});

describe("Browsers Hub proxy deadlines", () => {
  it("gives up on reads quickly but leaves Chromium launches time to finish", async () => {
    const timeout = vi.spyOn(AbortSignal, "timeout");
    try {
      const { server } = buildBrowserProxyApp();
      await server.request("/api/browsers/trpc/fleet.overview");
      expect(timeout.mock.calls).toEqual([[5000]]);
      timeout.mockClear();
      await server.request("/api/browsers/trpc/doctor", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{}",
      });
      expect(timeout.mock.calls).toEqual([[30_000]]);
    } finally {
      timeout.mockRestore();
    }
  });
});
