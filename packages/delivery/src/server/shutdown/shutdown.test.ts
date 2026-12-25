import { expect, test, vi } from "vitest";
import { createDatabase } from "#infrastructure/database.ts";
import { Delivery } from "#infrastructure/delivery.ts";
import { createTestApp } from "#testing/http-app.ts";
import { shutdownParts } from "./shutdown-fixture.ts";
import { runShutdown, shutdownSteps } from "./shutdown.ts";
import {
  ADMIN_PRINCIPAL,
  bearerHeaders,
  TRPC_TEST_TOKENS,
} from "#server/trpc/trpc-test-harness.ts";

test("a failing step skips neither the steps after it nor the result", async () => {
  const logged = vi.spyOn(console, "error").mockImplementation(() => null);
  const ran: string[] = [];
  const step = (name: string) => () => Promise.resolve(ran.push(name));
  expect(
    await runShutdown({
      listener: step("listener"),
      database: () => Promise.reject(new RangeError("private detail")),
      tracing: step("tracing"),
    }),
  ).toBe(false);
  expect(ran).toEqual(["listener", "tracing"]);
  expect(logged.mock.calls.join("")).toContain("database");
  expect(logged.mock.calls.join("")).not.toContain("private detail");
  expect(await runShutdown({ listener: step("listener") })).toBe(true);
});

test("Delivery stops in the order its parts depend on each other", async () => {
  const ran: string[] = [];
  const step = (name: string) => () => Promise.resolve(ran.push(name));
  const streams = new AbortController();
  streams.signal.addEventListener("abort", () => ran.push("streams"));
  const steps = shutdownSteps({
    drain: { untilDrained: step("drain") },
    imageRefreshListener: step("image refresh listener"),
    streams,
    server: { stop: step("server") },
    changeFeed: { stop: step("change feed") },
    database: { $disconnect: step("database") },
    featureFlags: step("feature flags"),
    errorReporting: step("error reporting"),
    tracing: { shutdown: step("tracing") },
  });
  expect(await runShutdown(steps)).toBe(true);
  expect(ran).toEqual([
    "drain",
    "image refresh listener",
    "streams",
    "server",
    "change feed",
    "database",
    "feature flags",
    "error reporting",
    "tracing",
  ]);
});

/** Reads a stream's first event; `rest` is what it sends until it ends. */
async function openStream(url: string, headers: Record<string, string>) {
  const response = await fetch(url, { headers });
  const reader = response.body?.getReader();
  if (reader === undefined) throw new Error("SSE body missing");
  const decoder = new TextDecoder();
  let text = "";
  while (!text.includes("ready")) {
    const { value } = await reader.read();
    text += decoder.decode(value, { stream: true });
  }
  const rest = async () => {
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) return "ended";
    }
  };
  return { rest: rest() };
}

test("stopping ends open change streams but finishes a request in flight", async () => {
  const streams = new AbortController();
  const asked = Promise.withResolvers<null>();
  const writesEnabled = Promise.withResolvers<boolean>();
  // Nothing listens there: no request below may need the database.
  const app = createTestApp(
    new Delivery(createDatabase("postgresql://user@127.0.0.1:1/none"), 1),
    {
      machineCredentials: [
        { token: TRPC_TEST_TOKENS.admin, principal: ADMIN_PRINCIPAL },
      ],
      writesEnabled: () => {
        asked.resolve(null);
        return writesEnabled.promise;
      },
    },
    undefined,
    { streamsEnd: streams.signal },
  );
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    idleTimeout: 60,
    fetch: app.fetch,
  });
  const origin = `http://127.0.0.1:${String(server.port)}`;
  const headers = bearerHeaders(TRPC_TEST_TOKENS.admin);
  try {
    const open = await Promise.all([
      openStream(`${origin}/api/v1/events`, headers),
      openStream(`${origin}/trpc/events.changes`, headers),
    ]);
    const write = fetch(`${origin}/api/v1/deployments`, {
      method: "POST",
      headers: { ...headers, "content-type": "application/json" },
      body: "{}",
    });
    await asked.promise;

    const stopped = runShutdown(
      shutdownSteps(shutdownParts({ streams, server })),
    );
    expect(await Promise.all(open.map(({ rest }) => rest))).toEqual([
      "ended",
      "ended",
    ]);
    // The write was waiting all along; it still gets Delivery's own answer.
    writesEnabled.resolve(false);
    const refused = await write;
    expect(refused.status).toBe(503);
    expect(await refused.json()).toMatchObject({ error: { code: "PAUSED" } });
    expect(await stopped).toBe(true);
  } finally {
    writesEnabled.resolve(false);
    await server.stop(true);
  }
});
