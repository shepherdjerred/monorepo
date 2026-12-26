import { listenForServerErrors } from "@shepherdjerred/bugsink-config/testing";
import { initTRPC, TRPCError } from "@trpc/server";
import { Hono } from "hono";
import { expect, onTestFinished, test, vi } from "vitest";

import { createExperimentsServerModule } from "#modules/experiments/server.ts";
import { createTrackerServerModule } from "#modules/tracker/server.ts";
import { mountModules, type ServerModule } from "#server/platform/module";
import { createAuthenticatedProxyModule } from "#server/platform/upstream-proxy";

function hub(...modules: ServerModule[]) {
  const errors = listenForServerErrors();
  onTestFinished(errors.stop);
  const app = new Hono();
  mountModules(app, modules);
  return { app, errors };
}

const operator = () => Promise.resolve({ login: "jerred" });
const refuse = () => Promise.reject(new Error("connect ECONNREFUSED"));

test("a module's failed procedures are reported, and refusals are not", async () => {
  const t = initTRPC.create();
  const { app, errors } = hub({
    id: "demo",
    register: vi.fn(),
    trpc: {
      router: t.router({
        crash: t.procedure.query(() => {
          throw new Error("query failed");
        }),
        missing: t.procedure.query(() => {
          throw new TRPCError({ code: "NOT_FOUND" });
        }),
      }),
      createContext: () => ({}),
    },
  });
  const crash = await app.request("/api/demo/trpc/crash");
  const missing = await app.request("/api/demo/trpc/missing");
  expect([crash.status, missing.status]).toEqual([500, 404]);
  expect(await errors.sent()).toEqual([
    {
      message: "query failed",
      tags: {
        service: "hub",
        module: "demo",
        method: "GET",
        route: "/api/demo/trpc/crash",
        operation: "query",
      },
    },
  ]);
});

test("each kind of proxy reports an upstream it cannot reach, once", async () => {
  const { app, errors } = hub(
    createAuthenticatedProxyModule({
      id: "things",
      displayName: "Things",
      apiPrefix: "/api/things",
      routePattern: "/*",
      isAllowedPath: () => true,
      config: {
        origin: "http://things:1",
        token: "t",
        authorize: () => Promise.resolve(null),
        fetch: refuse,
      },
    }),
    createExperimentsServerModule({
      origin: "http://experiments:1",
      token: "t",
      verifyOperator: operator,
      fetch: refuse,
    }),
    createTrackerServerModule({
      origin: "http://tracker:1",
      verifyOperator: operator,
      fetch: refuse,
    }),
  );
  const things = await app.request("/api/things/list");
  const experiments = await app.request("/api/experiments");
  const tracker = await app.request("/api/tracker/trpc/meta.bootstrap");
  expect([things.status, experiments.status, tracker.status]).toEqual([
    502, 503, 503,
  ]);
  const sent = await errors.sent();
  expect(sent).toHaveLength(3);
  expect(sent).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        message: "connect ECONNREFUSED",
        tags: expect.objectContaining({
          module: "things",
          upstreamPath: "/list",
        }),
      }),
      expect.objectContaining({
        message: "connect ECONNREFUSED",
        tags: expect.objectContaining({ upstream: "experiments" }),
      }),
      expect.objectContaining({
        message: "Tracker is unreachable.",
        tags: expect.objectContaining({
          module: "tracker",
          route: "/api/tracker/trpc/meta.bootstrap",
        }),
      }),
    ]),
  );
});

test("nothing is reported for a client that left or an outage the operator check reported", async () => {
  const { app, errors } = hub(
    createExperimentsServerModule({
      origin: "http://experiments:1",
      token: "t",
      verifyOperator: operator,
      fetch: refuse,
    }),
    createTrackerServerModule({
      origin: "http://tracker:1",
      verifyOperator: () =>
        Promise.resolve({ status: 503, error: "ingress unavailable" }),
      fetch: refuse,
    }),
  );
  const left = await app.request("/api/experiments", {
    signal: AbortSignal.abort(),
  });
  const unverified = await app.request("/api/tracker/trpc/meta.bootstrap");
  expect([left.status, unverified.status]).toEqual([503, 503]);
  expect(await errors.sent()).toEqual([]);
});
