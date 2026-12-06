import * as Sentry from "@sentry/bun";
import type { Envelope, Integration } from "@sentry/core";
import { afterEach, expect, test } from "vitest";
import { bugsinkDataCollection } from "@shepherdjerred/bugsink-config";
import {
  assertNoSentryEnvironment,
  bugsinkServerOptions,
} from "@shepherdjerred/bugsink-config/server";

afterEach(async () => {
  await Sentry.close();
});

test("server options pass every SDK-resolved setting explicitly", () => {
  const options = bugsinkServerOptions({
    dsn: "https://public@example.com/1",
    environment: "production",
    release: "2.0.0-1",
    env: { BUGSINK_DSN: "https://public@example.com/1" },
  });
  expect(options).toEqual({
    dsn: "https://public@example.com/1",
    environment: "production",
    release: "2.0.0-1",
    debug: false,
    attachStacktrace: false,
    sendClientReports: false,
    dataCollection: bugsinkDataCollection(),
    integrations: expect.any(Function) as unknown,
  });
  expect(options).not.toHaveProperty("tracesSampleRate");
});

test("server integrations drop ProcessSession and replace HTTP/Bun server integrations", () => {
  const options = bugsinkServerOptions({
    dsn: "https://public@example.com/1",
    environment: "production",
    release: "2.0.0-1",
    env: {},
  });
  const defaults = Sentry.getDefaultIntegrations({});
  const originalBunServer = defaults.find((i) => i.name === "BunServer");
  const originalHttp = defaults.find((i) => i.name === "Http");
  const originalBunHttpServer = defaults.find(
    (i) => i.name === "BunHttpServer",
  );
  const originalFetch = defaults.find((i) => i.name === "Fetch");

  const resolved: Integration[] = options.integrations(defaults);
  const names = resolved.map((i) => i.name);

  expect(names).not.toContain("ProcessSession");
  expect(names).toContain("BunServer");
  expect(names).toContain("Http");
  expect(names).toContain("BunHttpServer");
  expect(names).toContain("RequestData");
  expect(names).toContain("Fetch");

  expect(resolved.find((i) => i.name === "BunServer")).not.toBe(
    originalBunServer,
  );
  expect(resolved.find((i) => i.name === "Http")).not.toBe(originalHttp);
  expect(resolved.find((i) => i.name === "BunHttpServer")).not.toBe(
    originalBunHttpServer,
  );
  expect(resolved.find((i) => i.name === "Fetch")).toBe(originalFetch);
});

test("real @sentry/bun + Bun.serve emits zero session/sessions/client_report envelopes while sending real events", async () => {
  const capturedEnvelopes: Envelope[] = [];
  let droppedCount = 0;

  Sentry.init({
    ...bugsinkServerOptions({
      dsn: "https://public@example.com/1",
      environment: "test",
      release: "2.0.0-server-test",
      env: {},
    }),
    enableOpenTelemetrySetup: false,
    beforeSend(event) {
      if (event.message === "drop-me") {
        droppedCount += 1;
        return null;
      }
      return event;
    },
    transport: () => ({
      send(envelope) {
        capturedEnvelopes.push(envelope);
        return Promise.resolve({ statusCode: 200 });
      },
      flush() {
        return Promise.resolve(true);
      },
    }),
  });

  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(req) {
      const url = new URL(req.url);
      if (url.pathname === "/drop") {
        Sentry.captureMessage("drop-me", "info");
        return new Response("dropped");
      }
      if (url.pathname === "/error") {
        Sentry.captureException(new Error("real-request-error"));
        return new Response("errored", { status: 500 });
      }
      return new Response("ok");
    },
  });

  try {
    const baseUrl = `http://127.0.0.1:${String(server.port)}`;
    const okRes = await fetch(`${baseUrl}/ok`);
    const dropRes = await fetch(`${baseUrl}/drop`);
    const errorRes = await fetch(`${baseUrl}/error`);
    expect(okRes.status).toBe(200);
    expect(dropRes.status).toBe(200);
    expect(errorRes.status).toBe(500);

    await Sentry.flush(5000);
    await Sentry.close(2000);
  } finally {
    await server.stop(true);
  }

  expect(droppedCount).toBe(1);

  const itemTypes = capturedEnvelopes.flatMap(([, items]) =>
    items.map(([header]) => header.type),
  );
  expect(itemTypes).not.toContain("session");
  expect(itemTypes).not.toContain("sessions");
  expect(itemTypes).not.toContain("client_report");
  expect(itemTypes).toEqual(["event"]);

  const sentEvent = capturedEnvelopes[0]?.[1][0]?.[1];
  expect(sentEvent).toMatchObject({
    release: "2.0.0-server-test",
    environment: "test",
    exception: {
      values: [expect.objectContaining({ value: "real-request-error" })],
    },
  });
});

test.each(["SENTRY_DSN", "SENTRY_TRACE", "SENTRY_FOO"])(
  "server options reject %s in the environment",
  (key) => {
    expect(() =>
      bugsinkServerOptions({
        dsn: "https://public@example.com/1",
        environment: "production",
        release: undefined,
        env: { [key]: "set" },
      }),
    ).toThrow(`Unsupported Sentry SDK environment variables: ${key}.`);
  },
);

test("the environment guard lists every Sentry variable and ignores Bugsink ones", () => {
  expect(() =>
    assertNoSentryEnvironment({
      SENTRY_RELEASE: "x",
      BUGSINK_DSN: "y",
      SENTRY_DEBUG: "",
    }),
  ).toThrow(
    "Unsupported Sentry SDK environment variables: SENTRY_DEBUG, SENTRY_RELEASE.",
  );
  expect(() =>
    assertNoSentryEnvironment({ BUGSINK_DSN: "y", BUGSINK_RELEASE: "z" }),
  ).not.toThrow();
});
