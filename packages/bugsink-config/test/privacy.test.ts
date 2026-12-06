import * as Sentry from "@sentry/bun";
import type { Envelope, Event, Integration } from "@sentry/core";
import { afterEach, expect, test } from "vitest";
import {
  bugsinkBrowserOptions,
  bugsinkDataCollection,
} from "@shepherdjerred/bugsink-config";
import { bugsinkServerOptions } from "@shepherdjerred/bugsink-config/server";

afterEach(async () => {
  await Sentry.close();
});

test.each([
  { release: "image-release", expected: "image-release" },
  { release: undefined, expected: undefined },
  { release: 123, expected: undefined },
])(
  "browser options retain application identity and validate release $release",
  ({ release, expected }) => {
    const options = bugsinkBrowserOptions({
      dsn: "https://public@example.com/1",
      environment: "production",
      release,
    });
    expect(options).toEqual({
      dsn: "https://public@example.com/1",
      environment: "production",
      release: expected,
      attachStacktrace: false,
      sendClientReports: false,
      dataCollection: bugsinkDataCollection(),
      integrations: expect.any(Function) as unknown,
    });
    const sampleIntegrations: Integration[] = [
      { name: "Breadcrumbs" },
      { name: "BrowserSession" },
      { name: "GlobalHandlers" },
    ];
    expect(options.integrations(sampleIntegrations).map((i) => i.name)).toEqual(
      ["Breadcrumbs", "GlobalHandlers"],
    );
  },
);

test("the SDK filters automatic request identity while retaining error context", async () => {
  const envelopes: Envelope[] = [];
  const client = Sentry.init({
    dsn: "https://public@example.com/1",
    release: "privacy-test",
    environment: "test",
    dataCollection: bugsinkDataCollection(),
    enableOpenTelemetrySetup: false,
    tracesSampleRate: 0,
    defaultIntegrations: false,
    integrations: [Sentry.requestDataIntegration()],
    transport: () => ({
      send(envelope) {
        envelopes.push(envelope);
        return Promise.resolve({ statusCode: 200 });
      },
      flush() {
        return Promise.resolve(true);
      },
    }),
  });
  expect(client).toBeDefined();
  const event: Event = {
    exception: {
      values: [{ type: "Error", value: "Synthetic privacy check" }],
    },
    user: { id: "explicit-actor" },
    sdkProcessingMetadata: {
      normalizedRequest: {
        method: "GET",
        url: "https://example.com/?forwarded=private&mode=report",
        query_string: "forwarded=private&mode=report",
        headers: {
          forwarded: "private",
          "x-real-ip": "192.0.2.1",
          "remote-user": "private",
          cookie: "session=private",
          // Bearer-authenticated services (tasknotes-server) rely on the
          // SDK's built-in sensitive-key scrubbing, not the deny list above.
          authorization: "Bearer private",
          "x-api-key": "private",
          "x-request-id": "request-1",
        },
        cookies: { session: "private" },
      },
      ipAddress: "192.0.2.1",
    },
  };
  Sentry.captureEvent(event);
  await Sentry.flush();

  expect(envelopes).toHaveLength(1);
  const sent = envelopes[0]?.[1][0]?.[1];
  expect(sent).toMatchObject({
    release: "privacy-test",
    environment: "test",
    exception: event.exception,
    user: { id: "explicit-actor" },
    request: {
      method: "GET",
      headers: { "x-request-id": "request-1" },
    },
  });
  const serialized = JSON.stringify(sent);
  expect(serialized).not.toContain("private");
  expect(serialized).not.toContain("192.0.2.1");
  expect(serialized).toContain("mode=report");
});

test("the SDK keeps permissive v11 categories disabled", () => {
  const client = Sentry.init({
    dataCollection: bugsinkDataCollection(),
    enableOpenTelemetrySetup: false,
    defaultIntegrations: false,
  });
  expect(client?.getDataCollectionOptions()).toMatchObject({
    userInfo: false,
    cookies: false,
    httpBodies: [],
    genAI: { inputs: false, outputs: false },
    databaseQueryData: false,
    queues: false,
    graphQL: { document: false, variables: false },
  });
});

test("captured messages stay plain message events without a synthetic exception", async () => {
  const envelopes: Envelope[] = [];
  Sentry.init({
    ...bugsinkServerOptions({
      dsn: "https://public@example.com/1",
      environment: "test",
      release: "message-test",
      env: {},
    }),
    enableOpenTelemetrySetup: false,
    defaultIntegrations: false,
    transport: () => ({
      send(envelope) {
        envelopes.push(envelope);
        return Promise.resolve({ statusCode: 200 });
      },
      flush() {
        return Promise.resolve(true);
      },
    }),
  });
  Sentry.captureMessage("Supervisor restarted", "warning");
  await Sentry.flush();

  expect(envelopes).toHaveLength(1);
  const sent = envelopes[0]?.[1][0]?.[1];
  expect(sent).toMatchObject({
    message: "Supervisor restarted",
    level: "warning",
  });
  expect(sent).not.toHaveProperty("exception");
});
