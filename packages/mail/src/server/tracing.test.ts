import { startStalledCollector } from "@shepherdjerred/console-server/testing";
import { afterEach, expect, test, vi } from "vitest";
import { startMailServer } from "./server.ts";
import { buildSampleEnqueueInput } from "./store-contract.ts";
import { MailStore } from "./store.ts";

const TOKEN = "hub-secret-bearer-token-0001";

afterEach(() => {
  vi.unstubAllEnvs();
});

test("traces both listeners without mail content, and never waits for the collector", async () => {
  const collector = startStalledCollector();
  vi.stubEnv("OTEL_EXPORTER_OTLP_ENDPOINT", collector.endpoint);
  vi.stubEnv("OTEL_SERVICE_NAME", "mail");
  try {
    const store = MailStore.open(":memory:");
    const server = await startMailServer({
      env: {
        HOST: "127.0.0.1",
        PORT: "0",
        MAIL_API_PORT: "0",
        MAIL_RELAY_ENABLED_FALLBACK: "false",
        MAIL_CLIENTS_JSON: JSON.stringify({
          hub: { token: TOKEN, allowedFromDomains: ["sjer.red"] },
        }),
      },
      store,
    });
    const admin = `http://127.0.0.1:${String(server.port)}`;
    const api = `http://127.0.0.1:${String(server.apiPort)}`;
    const headers = { authorization: `Bearer ${TOKEN}` };

    const [ready, sent, listed] = await Promise.all([
      fetch(`${admin}/readyz`),
      fetch(`${api}/v1/messages`, {
        method: "POST",
        headers,
        body: JSON.stringify({
          to: ["private-recipient@example.test"],
          from: "Hub <private-sender@sjer.red>",
          subject: "private subject",
          plainBody: "private body",
        }),
      }),
      fetch(`${admin}/api/admin/messages?q=private-recipient@example.test`),
    ]);
    expect(ready.status).toBe(200);
    expect(sent.status).toBe(202);
    expect(listed.status).toBe(200);

    // An unhandled failure whose message quotes the recipient.
    vi.spyOn(store, "getMessageDetail").mockImplementation(() => {
      throw new RangeError("cannot load private-recipient@example.test");
    });
    const failed = await fetch(`${admin}/api/admin/messages/some-id`);
    expect(failed.status).toBe(500);

    const stopping = performance.now();
    await server.stop();
    // The export is bounded at 2 s; the rest is room for a loaded CI host.
    expect(performance.now() - stopping).toBeLessThan(5000);

    expect(collector.spanNames()).toEqual(
      expect.arrayContaining([
        "GET /readyz",
        "POST /v1/messages",
        "GET /api/admin/messages",
        "GET /api/admin/messages/:id",
      ]),
    );
    expect(collector.resourceAttributes()).toContainEqual({
      key: "service.name",
      value: { stringValue: "mail" },
    });
    expect(collector.payload()).toContain("RangeError");
    expect(collector.payload()).not.toContain("private");
    expect(collector.payload()).not.toContain(TOKEN);
  } finally {
    await collector.stop();
  }
}, 30_000);

test("finishes the message it is sending, and claims no other, while it waits for the collector", async () => {
  const collector = startStalledCollector();
  vi.stubEnv("OTEL_EXPORTER_OTLP_ENDPOINT", collector.endpoint);
  const sending = Promise.withResolvers<null>();
  const release = Promise.withResolvers<null>();
  let sends = 0;
  try {
    const store = MailStore.open(":memory:");
    for (const idempotencyKey of ["first", "second"])
      store.enqueueMessage(buildSampleEnqueueInput({ idempotencyKey }));
    const server = await startMailServer({
      env: {
        HOST: "127.0.0.1",
        PORT: "0",
        MAIL_RELAY_ENABLED_FALLBACK: "true",
      },
      store,
      sendRawMail: async () => {
        sends += 1;
        sending.resolve(null);
        await release.promise;
        return { smtpCode: 250, smtpResponse: "250 ok" };
      },
    });
    await fetch(`http://127.0.0.1:${String(server.port)}/readyz`);
    await sending.promise;

    const stopped = server.stop();
    release.resolve(null);
    await stopped;

    expect(collector.spanNames()).toContain("GET /readyz");
    expect(sends).toBe(1);
    expect(store.statusCounts()).toMatchObject({
      sent: 1,
      sending: 0,
      queued: 1,
    });
  } finally {
    await collector.stop();
  }
}, 30_000);
