import * as Sentry from "@sentry/bun";
import { privateServerErrorOptions } from "@shepherdjerred/bugsink-config/server";
import { initConsoleTracing } from "@shepherdjerred/console-server";
import { startStalledCollector } from "@shepherdjerred/console-server/testing";
import { expect, test, vi } from "vitest";
import { DeliveryError } from "#domain/error.ts";
import { createDatabase } from "#infrastructure/database.ts";
import { Delivery } from "#infrastructure/delivery.ts";
import { createTestApp } from "#testing/http-app.ts";
import {
  ADMIN_PRINCIPAL,
  bearerHeaders,
  TRPC_TEST_TOKENS,
} from "./trpc/trpc-test-harness.ts";

test("traces REST and tRPC without credentials, queries or input, and never waits for the collector", async () => {
  const collector = startStalledCollector();
  // As the server starts: error reporting first, which must not take the
  // process-wide tracer provider.
  Sentry.init(privateServerErrorOptions("test", "redacted"));
  const tracing = initConsoleTracing({
    defaultServiceName: "delivery",
    env: { OTEL_EXPORTER_OTLP_ENDPOINT: collector.endpoint },
  });
  try {
    expect(tracing).toMatchObject({ enabled: true, managed: true });
    // Nothing listens there: no request below may need the database.
    const delivery = new Delivery(
      createDatabase("postgresql://user@127.0.0.1:1/none"),
      1,
    );
    vi.spyOn(delivery, "overview").mockRejectedValue(
      new DeliveryError("CONFLICT", "private conflict"),
    );
    vi.spyOn(delivery, "versions").mockRejectedValue(
      new RangeError("private failure"),
    );
    const app = createTestApp(delivery, {
      machineCredentials: [
        { token: TRPC_TEST_TOKENS.admin, principal: ADMIN_PRINCIPAL },
      ],
      writesEnabled: () => Promise.resolve(true),
    });
    const headers = {
      ...bearerHeaders(TRPC_TEST_TOKENS.admin),
      "content-type": "application/json",
    };
    const started = performance.now();
    const [live, identity, batch, invalid, unauthorized] = await Promise.all([
      app.request("/healthz"),
      app.request("/api/v1/identity?private=query", { headers }),
      app.request("/trpc/identity,identity?batch=1&input=%7B%7D", {
        headers,
      }),
      app.request("/trpc/deployment.request", {
        method: "POST",
        headers,
        body: JSON.stringify({ environmentId: { private: "input" } }),
      }),
      app.request("/api/v1/identity", {
        headers: bearerHeaders("private-credential"),
      }),
    ]);
    expect(performance.now() - started).toBeLessThan(1500);
    expect(live.status).toBe(200);
    expect(identity.status).toBe(200);
    expect(batch.status).toBe(200);
    expect(invalid.status).toBe(400);
    expect(unauthorized.status).toBe(401);

    const answers = await Promise.all(
      [
        "/api/v1/nothing",
        "/api/v1/overview",
        "/trpc/overview",
        "/api/v1/versions",
      ].map((path) => app.request(path, { headers })),
    );
    expect(answers.map(({ status }) => status)).toEqual([404, 409, 409, 500]);

    const stopping = performance.now();
    await tracing.shutdown();
    // The export is bounded at 2 s; the rest is room for a loaded CI host.
    expect(performance.now() - stopping).toBeLessThan(5000);

    expect(collector.spanNames()).toEqual(
      expect.arrayContaining([
        "GET /healthz",
        "GET /api/v1/identity",
        "GET /trpc/*",
        "trpc.identity",
        "POST /trpc/deployment.request",
        "trpc.deployment.request",
      ]),
    );
    // A refusal is an answer: only the unexpected failure is an error span.
    expect(collector.failedSpanNames()).toEqual(["GET /api/v1/versions"]);
    expect(collector.resourceAttributes()).toContainEqual({
      key: "service.name",
      value: { stringValue: "delivery" },
    });
    expect(collector.payload()).not.toContain("private");
    expect(collector.payload()).not.toContain(TRPC_TEST_TOKENS.admin);
  } finally {
    await tracing.shutdown();
    await Sentry.close();
    await collector.stop();
  }
}, 30_000);
