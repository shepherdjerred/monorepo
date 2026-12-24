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
  ownerWakeupEnabled?: () => Promise<boolean>,
) {
  const forward = vi.fn<NonNullable<HubProxyUpstreamConfig["fetch"]>>(() =>
    Promise.resolve(upstreamBody),
  );
  const app = new Hono();
  app.get("/readyz", (context) => context.json({ status: "ok" }));
  mountModules(app, [
    createAgentsServerModule(
      {
        origin: "http://agents.agents.svc:7460",
        token: "agents-hub-token",
        authorize: () =>
          Promise.resolve(
            status === null
              ? null
              : { status, error: "operator identity is not authorized" },
          ),
        fetch: forward,
      },
      ownerWakeupEnabled === undefined ? undefined : { ownerWakeupEnabled },
    ),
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

  it("forwards ownership, orphan, links.byKind, and dispatch status reads", async () => {
    const { app, forward } = fixture();
    const ownership = await app.request("/api/agents/trpc/agents.ownership");
    const orphans = await app.request("/api/agents/trpc/agents.orphans");
    const linksByKind = await app.request(
      "/api/agents/trpc/links.byKind?input=%7B%22kind%22%3A%22pr%22%7D",
    );
    const dispatchStatus = await app.request(
      "/api/agents/trpc/dispatch.status",
    );
    expect(ownership.status).toBe(200);
    expect(orphans.status).toBe(200);
    expect(linksByKind.status).toBe(200);
    expect(dispatchStatus.status).toBe(200);
    expect(forward).toHaveBeenCalledTimes(4);
  });

  it("gates wakeups.list on agent-owner-wakeup-enabled and rejects wakeup mutations", async () => {
    const enabledFixture = fixture(null, undefined, () =>
      Promise.resolve(true),
    );
    const allowed = await enabledFixture.app.request(
      "/api/agents/trpc/wakeups.list",
    );
    expect(allowed.status).toBe(200);
    expect(enabledFixture.forward).toHaveBeenCalledTimes(1);

    const disabledFixture = fixture(null, undefined, () =>
      Promise.resolve(false),
    );
    const blocked = await disabledFixture.app.request(
      "/api/agents/trpc/wakeups.list",
    );
    expect(blocked.status).toBe(503);
    await expect(blocked.json()).resolves.toEqual({
      error: "Agent owner wakeups are disabled by feature flag",
    });
    expect(disabledFixture.forward).not.toHaveBeenCalled();

    const nonWakeup = await disabledFixture.app.request(
      "/api/agents/trpc/agents.list",
    );
    expect(nonWakeup.status).toBe(200);
    expect(disabledFixture.forward).toHaveBeenCalledTimes(1);

    const unauthFixture = fixture(403, undefined, () => Promise.resolve(false));
    const unauth = await unauthFixture.app.request(
      "/api/agents/trpc/wakeups.list",
    );
    expect(unauth.status).toBe(403);

    const enqueue = await enabledFixture.app.request(
      "/api/agents/trpc/wakeups.enqueue",
    );
    expect(enqueue.status).toBe(404);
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
    const dispatchEnqueue = await app.request(
      "/api/agents/trpc/dispatch.enqueue",
      { method: "POST" },
    );
    const dispatchCancel = await app.request(
      "/api/agents/trpc/dispatch.cancel",
      { method: "POST" },
    );
    expect(writeProcedure.status).toBe(404);
    expect(opsProcedure.status).toBe(404);
    expect(postMutation.status).toBe(404);
    expect(dispatchEnqueue.status).toBe(404);
    expect(dispatchCancel.status).toBe(404);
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

  it("resolves AGENTS_* config and returns null when incomplete", () => {
    expect(resolveAgentsUpstreamConfig({})).toBeNull();

    expect(
      resolveAgentsUpstreamConfig({
        AGENTS_INTERNAL_URL: "http://agents.agents.svc:7460",
        AGENTS_HUB_TOKEN: "a".repeat(32),
        AGENTS_INGRESS_IDENTITY_DIR: "/var/run/agents",
        AGENTS_OPERATOR_LOGINS: "jerred@example.com, ops@example.com",
      }),
    ).toEqual({
      origin: "http://agents.agents.svc:7460",
      token: "a".repeat(32),
      identityDirectory: "/var/run/agents",
      operatorLogins: ["jerred@example.com", "ops@example.com"],
    });
  });
});
