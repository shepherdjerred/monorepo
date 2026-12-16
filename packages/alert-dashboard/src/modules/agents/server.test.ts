import { Hono } from "hono";
import { describe, expect, it, vi } from "vitest";

import { mountModules } from "#server/platform/module";
import type { HubProxyUpstreamConfig } from "#server/platform/upstream-proxy";

import {
  createAgentsServerModule,
  resolveAgentsUpstreamConfig,
} from "./server.ts";

function fixture(
  status: 401 | 403 | null = null,
  upstreamBody: Response = Response.json([
    { result: { data: { items: [], total: 0, nextCursor: null } } },
  ]),
) {
  const forward = vi.fn<NonNullable<HubProxyUpstreamConfig["fetch"]>>(() =>
    Promise.resolve(upstreamBody),
  );
  const app = new Hono();
  app.get("/readyz", (context) => context.json({ status: "ok" }));
  mountModules(app, [
    createAgentsServerModule({
      origin: "http://agents.agents.svc:7460",
      token: "agents-hub-token",
      authorize: () =>
        Promise.resolve(
          status === null
            ? null
            : { status, error: "operator identity is not authorized" },
        ),
      fetch: forward,
    }),
  ]);
  return { app, forward };
}

describe("Agents Hub proxy", () => {
  it("forwards authorized batched tRPC reads with the Hub token and no-store headers", async () => {
    const { app, forward } = fixture();
    const response = await app.request(
      "/api/agents/trpc/agents.list,agents.byKey?batch=1&input=%7B%7D",
      {
        headers: {
          authorization: "Bearer browser-supplied",
          cookie: "session=secret",
        },
      },
    );
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    expect(forward).toHaveBeenCalledWith(
      new URL(
        "http://agents.agents.svc:7460/trpc/agents.list,agents.byKey?batch=1&input=%7B%7D",
      ),
      expect.objectContaining({
        method: "GET",
        redirect: "error",
        headers: {
          accept: "application/json",
          authorization: "Bearer agents-hub-token",
        },
      }),
    );
  });

  it("forwards ownership and orphan reads", async () => {
    const { app, forward } = fixture();
    const ownership = await app.request("/api/agents/trpc/agents.ownership");
    const orphans = await app.request("/api/agents/trpc/agents.orphans");
    expect(ownership.status).toBe(200);
    expect(orphans.status).toBe(200);
    expect(forward).toHaveBeenCalledTimes(2);
  });

  it("blocks unauthorized callers before hitting upstream", async () => {
    const { app, forward } = fixture(403);
    const response = await app.request("/api/agents/trpc/agents.list");
    expect(response.status).toBe(403);
    expect(forward).not.toHaveBeenCalled();
  });

  it("rejects write/ops procedures and POST mutations at the Hub boundary", async () => {
    const { app, forward } = fixture();
    const writeProcedure = await app.request("/api/agents/trpc/agents.end");
    const opsProcedure = await app.request("/api/agents/trpc/ops.sweepStale");
    const postMutation = await app.request("/api/agents/trpc/agents.register", {
      method: "POST",
    });
    expect(writeProcedure.status).toBe(404);
    expect(opsProcedure.status).toBe(404);
    expect(postMutation.status).toBe(404);
    expect(forward).not.toHaveBeenCalled();
  });

  it("rejects unexpected non-JSON upstream responses with 502", async () => {
    const { app } = fixture(
      null,
      new Response("<html>bad</html>", {
        headers: { "content-type": "text/html" },
      }),
    );
    const response = await app.request("/api/agents/trpc/agents.list");
    expect(response.status).toBe(502);
    await expect(response.json()).resolves.toEqual({
      error: "Agents is currently unavailable",
    });
  });

  it("returns 503 when unconfigured and keeps core Hub readyz healthy", async () => {
    const app = new Hono();
    app.get("/readyz", (context) => context.json({ status: "ok" }));
    mountModules(app, [createAgentsServerModule(null)]);

    const listRes = await app.request("/api/agents/trpc/agents.list");
    const readyAgents = await app.request("/readyz/agents");
    const readyCore = await app.request("/readyz");
    expect(listRes.status).toBe(503);
    expect(readyAgents.status).toBe(503);
    expect(readyCore.status).toBe(200);
  });

  it("resolves AGENTS_* config and falls back to BRIM_* when AGENTS_* is unset", () => {
    expect(
      resolveAgentsUpstreamConfig({
        BRIM_API_URL: "http://brim.brim.svc:7460",
        BRIM_HUB_TOKEN: "b".repeat(32),
        BRIM_INGRESS_IDENTITY_DIR: "/var/run/brim",
        BRIM_OPERATOR_LOGINS: "jerred@example.com",
      }),
    ).toEqual({
      origin: "http://brim.brim.svc:7460",
      token: "b".repeat(32),
      identityDirectory: "/var/run/brim",
      operatorLogins: ["jerred@example.com"],
    });

    expect(
      resolveAgentsUpstreamConfig({
        AGENTS_INTERNAL_URL: "http://agents.agents.svc:7460",
        AGENTS_HUB_TOKEN: "a".repeat(32),
        AGENTS_INGRESS_IDENTITY_DIR: "/var/run/agents",
        AGENTS_OPERATOR_LOGINS: "jerred@example.com, ops@example.com",
        BRIM_API_URL: "http://brim.brim.svc:7460",
        BRIM_HUB_TOKEN: "b".repeat(32),
      }),
    ).toEqual({
      origin: "http://agents.agents.svc:7460",
      token: "a".repeat(32),
      identityDirectory: "/var/run/agents",
      operatorLogins: ["jerred@example.com", "ops@example.com"],
    });
  });
});
