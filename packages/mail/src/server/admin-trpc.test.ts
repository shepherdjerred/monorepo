import { createConsoleClient } from "@shepherdjerred/console-server/caller";
import { afterEach, describe, expect, test } from "vitest";
import { createMailSender } from "@shepherdjerred/mail/sender";
import type { AppRouter } from "@shepherdjerred/mail/shared/trpc-contract.ts";
import { createAdminServer } from "./admin-app.ts";
import type { MailClientsMap } from "./auth.ts";
import { DEFAULT_MAIL_SETTINGS } from "./config.ts";
import { createMailMetrics } from "./metrics.ts";
import { startMailServer, type RunningMailServer } from "./server.ts";
import { MailStore } from "./store.ts";

const CLIENTS: MailClientsMap = {
  media: {
    token: "media-secret-bearer-token-0003",
    allowedFromDomains: ["sjer.red"],
  },
};

function failedMessage(store: MailStore, subject: string): string {
  const enqueued = store.enqueueMessage({
    clientId: "media",
    protocol: "http",
    rfcMessageId: `<${subject.replaceAll(" ", "-")}@sjer.red>`,
    mailFrom: "media@sjer.red",
    recipients: ["ops@sjer.red"],
    fromHeader: "Media <media@sjer.red>",
    toHeader: "ops@sjer.red",
    subject,
    tag: "media-request",
    plainBody: "Body content",
    htmlBody: null,
    headers: { subject },
    rawMime: new TextEncoder().encode(`Subject: ${subject}\r\n\r\nBody\r\n`),
  });
  store.claimNextDue();
  store.recordAttempt({
    messageId: enqueued.message.id,
    startedAt: new Date().toISOString(),
    finishedAt: new Date().toISOString(),
    durationMs: 12,
    outcome: "permanent_error",
    smtpCode: 550,
    smtpResponse: "550 Bad mailbox",
    error: "Bad mailbox",
  });
  return enqueued.message.id;
}

function openAdmin() {
  const store = MailStore.open(":memory:");
  let woken = 0;
  const server = createAdminServer({
    store,
    upstreamHost: "smtp.fastmail.com",
    upstreamPort: 587,
    smtpListenerPort: 25,
    isRelayEnabled: async () => true,
    getSettings: async () => DEFAULT_MAIL_SETTINGS,
    configuredClientIds: ["media"],
    onMessageQueued: () => {
      woken += 1;
    },
    metrics: createMailMetrics(),
  });
  const client = createConsoleClient<AppRouter>({
    url: "http://mail.tailnet.test",
    fetch: async (input, init) => server.app.request(input, init),
  });
  return { store, server, client, woken: () => woken };
}

describe("the operator console's tRPC procedures", () => {
  test("read the overview, a filtered list and one message as REST does", async () => {
    const { store, server, client } = openAdmin();
    const id = failedMessage(store, "Request ready");
    failedMessage(store, "Another one");

    const overview = await client.overview.query();
    const restOverviewResponse = await server.app.request(
      "/api/admin/overview",
    );
    const restOverview: unknown = await restOverviewResponse.json();
    expect(overview).toEqual(restOverview);
    expect(overview.counts.failed).toBe(2);

    const list = await client.messages.list.query({
      status: "failed",
      clientId: "media",
      q: "  ready ",
    });
    expect(list.total).toBe(1);
    expect(list.items[0]?.id).toBe(id);
    const restListResponse = await server.app.request(
      "/api/admin/messages?status=failed&clientId=media&q=ready",
    );
    const restList: unknown = await restListResponse.json();
    expect(list).toEqual(restList);

    const detail = await client.messages.get.query({ id });
    expect(detail.attempts).toHaveLength(1);
    await expect(
      client.messages.get.query({ id: "missing" }),
    ).rejects.toMatchObject({ data: { code: "NOT_FOUND", httpStatus: 404 } });
    await expect(
      client.messages.list.query({ limit: 500 }),
    ).rejects.toMatchObject({ data: { code: "BAD_REQUEST" } });
  });

  test("retry re-queues a failed message once and wakes the relay", async () => {
    const { store, client, woken } = openAdmin();
    const id = failedMessage(store, "Retry me");

    const retried = await client.messages.retry.mutate({ id });
    expect(retried.message.status).toBe("queued");
    expect(woken()).toBe(1);

    await expect(client.messages.retry.mutate({ id })).rejects.toMatchObject({
      message: "Cannot retry message in 'queued' status",
      data: { code: "CONFLICT", httpStatus: 409 },
    });
    await expect(
      client.messages.retry.mutate({ id: "missing" }),
    ).rejects.toMatchObject({ data: { code: "NOT_FOUND" } });
  });

  test("cancel transitions a queued message to failed over tRPC and REST", async () => {
    const { store, server, client } = openAdmin();
    const enqueued = store.enqueueMessage({
      clientId: "media",
      protocol: "http",
      rfcMessageId: "<cancel-me@sjer.red>",
      mailFrom: "media@sjer.red",
      recipients: ["ops@sjer.red"],
      fromHeader: "Media <media@sjer.red>",
      toHeader: "ops@sjer.red",
      subject: "Cancel me",
      tag: "media-request",
      plainBody: "Body content",
      htmlBody: null,
      headers: { subject: "Cancel me" },
      rawMime: new TextEncoder().encode("Subject: Cancel me\r\n\r\nBody\r\n"),
    });

    const cancelled = await client.messages.cancel.mutate({
      id: enqueued.message.id,
      reason: "Superseded",
    });
    expect(cancelled.message.status).toBe("failed");
    expect(cancelled.message.lastError).toBe(
      "Cancelled by operator: Superseded",
    );

    await expect(
      client.messages.cancel.mutate({ id: enqueued.message.id }),
    ).rejects.toMatchObject({
      message: "Cannot cancel message in 'failed' status",
      data: { code: "CONFLICT", httpStatus: 409 },
    });
    await expect(
      client.messages.cancel.mutate({ id: "missing" }),
    ).rejects.toMatchObject({ data: { code: "NOT_FOUND", httpStatus: 404 } });

    const second = store.enqueueMessage({
      clientId: "media",
      protocol: "http",
      rfcMessageId: "<cancel-rest@sjer.red>",
      mailFrom: "media@sjer.red",
      recipients: ["ops@sjer.red"],
      fromHeader: "Media <media@sjer.red>",
      toHeader: "ops@sjer.red",
      subject: "Cancel via REST",
      tag: null,
      plainBody: "Body",
      htmlBody: null,
      headers: { subject: "Cancel via REST" },
      rawMime: new TextEncoder().encode(
        "Subject: Cancel via REST\r\n\r\nBody\r\n",
      ),
    });
    const restRes = await server.app.request(
      `/api/admin/messages/${second.message.id}/cancel`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ reason: "No longer needed" }),
      },
    );
    expect(restRes.status).toBe(200);
    await expect(restRes.json()).resolves.toMatchObject({
      message: {
        id: second.message.id,
        status: "failed",
        lastError: "Cancelled by operator: No longer needed",
      },
    });
    const conflictRes = await server.app.request(
      `/api/admin/messages/${second.message.id}/cancel`,
      { method: "POST" },
    );
    expect(conflictRes.status).toBe(409);
  });
});

describe("both listeners on the console kit", () => {
  const running: RunningMailServer[] = [];
  afterEach(async () => {
    for (const server of running.splice(0)) await server.stop();
  });

  test("a send over the network through the client is counted and scraped on :7370", async () => {
    const server = await startMailServer({
      env: {
        HOST: "127.0.0.1",
        PORT: "0",
        MAIL_API_PORT: "0",
        MAIL_DATABASE_PATH: ":memory:",
        MAIL_CLIENTS_JSON: JSON.stringify(CLIENTS),
        FEATURE_FLAGS_MODE: "disabled",
        MAIL_RELAY_ENABLED_FALLBACK: "false",
      },
    });
    running.push(server);

    const sender = createMailSender({
      baseUrl: `http://127.0.0.1:${String(server.apiPort)}`,
      token: "media-secret-bearer-token-0003",
    });
    const sent = await sender.send({
      to: ["ops@sjer.red"],
      from: "Media <media@sjer.red>",
      subject: "Your request is ready",
      plainBody: "Dune is ready to watch.",
      tag: "media-request-1",
      idempotencyKey: "request-1",
    });
    expect(sent.deduplicated).toBe(false);
    await expect(sender.receipt(sent.id)).resolves.toMatchObject({
      id: sent.id,
      tag: "media-request-1",
    });

    const scrapeResponse = await fetch(
      `http://127.0.0.1:${String(server.port)}/metrics`,
    );
    const scrape = await scrapeResponse.text();
    expect(scrape).toContain(
      'mail_api_requests_total{surface="trpc",operation="send",client_id="media",service="mail"} 1',
    );
    expect(scrape).toMatch(
      /mail_api_http_request_duration_seconds_count\{service="mail",method="POST",route="\/trpc\/\*",status="200"\} 1/u,
    );

    const ready = await fetch(`http://127.0.0.1:${String(server.port)}/readyz`);
    expect(ready.status).toBe(200);
  });
});
