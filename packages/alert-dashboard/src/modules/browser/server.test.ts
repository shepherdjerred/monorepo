import { Hono } from "hono";
import { describe, expect, it, vi } from "vitest";

import { mountModules } from "#server/platform/module";
import type { HubProxyUpstreamConfig } from "#server/platform/upstream-proxy";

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
