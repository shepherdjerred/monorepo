import PostalMime from "postal-mime";
import { describe, expect, test } from "vitest";
import {
  SendMessageRequestSchema,
  SendMessageResponseSchema,
  type AdminMessageDetail,
  type SendMessageRequest,
} from "@shepherdjerred/mail/shared/contract.ts";
import { createMailSender } from "@shepherdjerred/mail/sender";
import type { MailClientsMap } from "./auth.ts";
import { DEFAULT_MAIL_SETTINGS } from "./config.ts";
import { createApiServer } from "./http-api.ts";
import { createMailMetrics } from "./metrics.ts";
import { MailStore } from "./store.ts";

const HUB_TOKEN = "hub-secret-bearer-token-0001";
const CLIENTS: MailClientsMap = {
  "alert-dashboard": { token: HUB_TOKEN, allowedFromDomains: ["sjer.red"] },
};
const FIXED_NOW = new Date("2026-12-03T18:00:00.000Z");

/** The alert mail Hub sends: HTML and text, custom headers, a Message-ID. */
const ALERT_MAIL: SendMessageRequest = {
  to: ["Jerred <jerred@sjer.red>", "ops@sjer.red"],
  from: "Hub Alerts <alerts@sjer.red>",
  subject: "[FIRING] KubePodCrashLooping in media",
  htmlBody:
    "<!doctype html><html><body><h1>KubePodCrashLooping</h1><p>media/worker restarted 5 times.</p></body></html>",
  plainBody: "KubePodCrashLooping\nmedia/worker restarted 5 times.",
  headers: { "X-Alert-Fingerprint": "a1b2c3d4", "X-Priority": "1" },
  messageId: "alert-a1b2c3d4-1764784800@sjer.red",
  tag: "alert-dashboard-opening",
  idempotencyKey: "alert-a1b2c3d4-1764784800",
};

function openApi() {
  const store = MailStore.open(":memory:");
  const metrics = createMailMetrics();
  let queued = 0;
  const server = createApiServer({
    store,
    clients: CLIENTS,
    getSettings: async () => DEFAULT_MAIL_SETTINGS,
    onMessageQueued: () => {
      queued += 1;
    },
    metrics,
    now: () => FIXED_NOW,
  });
  return {
    store,
    metrics,
    app: server.app,
    queued: () => queued,
    sender: createMailSender({
      baseUrl: "http://mail.mail.svc.cluster.local:7371",
      token: HUB_TOKEN,
      fetch: async (input, init) => server.app.request(input, init),
    }),
  };
}

/**
 * MIME synthesis stamps a `Date` header and random multipart boundaries;
 * everything else in a stored message is fixed by the request.
 */
function normalizeMime(raw: string): string {
  let normalized = raw.replace(/^Date: .*\r\n/mu, "Date: <date>\r\n");
  for (const match of raw.matchAll(/boundary="([^"]+)"/gu)) {
    const boundary = match[1];
    if (boundary !== undefined) {
      normalized = normalized.replaceAll(boundary, "<boundary>");
    }
  }
  return normalized;
}

function storedMessage(store: MailStore, id: string) {
  const detail = store.getMessageDetail(id);
  if (detail === null) throw new Error(`message ${id} was not stored`);
  const claimed = store.claimNextDue(FIXED_NOW.toISOString());
  if (claimed?.id !== id) throw new Error(`message ${id} was not due`);
  const {
    id: _id,
    headers: { date: _date, "content-type": contentType, ...headers },
    ...fields
  }: AdminMessageDetail = detail;
  return {
    fields,
    headers,
    contentType: contentType?.replace(/boundary="[^"]+"/u, 'boundary="<b>"'),
    rawMime: normalizeMime(new TextDecoder().decode(claimed.rawMime)),
    envelope: {
      mailFrom: claimed.mailFrom,
      recipients: claimed.recipients,
      protocol: claimed.protocol,
      clientId: claimed.clientId,
    },
  };
}

describe("a send through the typed client stores what REST stores", () => {
  test("the same alert mail is the same stored message, envelope and MIME", async () => {
    const viaRest = openApi();
    const restResponse = await viaRest.app.request("/v1/messages", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${HUB_TOKEN}`,
      },
      body: JSON.stringify(ALERT_MAIL),
    });
    expect(restResponse.status).toBe(202);
    const restReceipt = SendMessageResponseSchema.parse(
      await restResponse.json(),
    );

    const viaClient = openApi();
    const clientReceipt = await viaClient.sender.send(ALERT_MAIL);

    expect({ ...clientReceipt, id: "<id>" }).toEqual({
      ...restReceipt,
      id: "<id>",
    });
    expect(clientReceipt).toMatchObject({
      rfcMessageId: "<alert-a1b2c3d4-1764784800@sjer.red>",
      status: "queued",
      deduplicated: false,
    });

    const restStored = storedMessage(viaRest.store, restReceipt.id);
    const clientStored = storedMessage(viaClient.store, clientReceipt.id);
    expect(clientStored).toEqual(restStored);
    expect(clientStored.fields).toMatchObject({
      clientId: "alert-dashboard",
      protocol: "http",
      subject: ALERT_MAIL.subject,
      htmlBody: ALERT_MAIL.htmlBody,
      plainBody: ALERT_MAIL.plainBody,
      tag: "alert-dashboard-opening",
      idempotencyKey: "alert-a1b2c3d4-1764784800",
      recipients: ["jerred@sjer.red", "ops@sjer.red"],
    });
    expect(clientStored.headers).toMatchObject({
      "x-alert-fingerprint": "a1b2c3d4",
      "x-mail-tag": "alert-dashboard-opening",
    });
    expect(clientStored.rawMime).toContain("<h1>KubePodCrashLooping</h1>");

    expect(viaRest.queued()).toBe(1);
    expect(viaClient.queued()).toBe(1);
  });

  test("replays, receipts and refusals match REST's statuses", async () => {
    const api = openApi();
    const first = await api.sender.send(ALERT_MAIL);
    const replay = await api.sender.send(ALERT_MAIL);
    expect(replay).toEqual({ ...first, deduplicated: true });
    expect(api.queued()).toBe(1);

    const receipt = await api.sender.receipt(first.id);
    expect(receipt).toMatchObject({
      id: first.id,
      status: "queued",
      recipients: ["jerred@sjer.red", "ops@sjer.red"],
      tag: "alert-dashboard-opening",
    });

    await expect(api.sender.receipt("missing")).rejects.toMatchObject({
      name: "MailCallError",
      kind: "not-found",
      status: 404,
    });
    await expect(
      api.sender.send({ ...ALERT_MAIL, from: "Hub <alerts@evil.example>" }),
    ).rejects.toMatchObject({ kind: "forbidden", status: 403 });
    await expect(
      api.sender.send({ ...ALERT_MAIL, htmlBody: "", plainBody: "" }),
    ).rejects.toMatchObject({ kind: "invalid", status: 400 });
    await expect(
      api.sender.send({ ...ALERT_MAIL, to: ["not an address"] }),
    ).rejects.toMatchObject({ kind: "invalid", status: 400 });

    const stranger = createMailSender({
      baseUrl: "http://mail.test",
      token: "not-a-configured-token",
      fetch: async (input, init) => api.app.request(input, init),
    });
    await expect(stranger.send(ALERT_MAIL)).rejects.toMatchObject({
      kind: "unauthorized",
      status: 401,
    });
  });

  test("the per-caller rate limit refuses with 429 on both surfaces", async () => {
    const store = MailStore.open(":memory:");
    const server = createApiServer({
      store,
      clients: CLIENTS,
      getSettings: async () => ({
        ...DEFAULT_MAIL_SETTINGS,
        maxPerClientPerTenMinutes: 1,
      }),
      onMessageQueued: () => {
        // The rate-limit check runs before the relay is woken.
      },
    });
    const sender = createMailSender({
      baseUrl: "http://mail.test",
      token: HUB_TOKEN,
      fetch: async (input, init) => server.app.request(input, init),
    });
    await sender.send({ ...ALERT_MAIL, idempotencyKey: "one" });
    await expect(
      sender.send({ ...ALERT_MAIL, idempotencyKey: "two" }),
    ).rejects.toMatchObject({ kind: "rate-limited", status: 429 });
    const rest = await server.app.request("/v1/messages", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${HUB_TOKEN}`,
      },
      body: JSON.stringify({ ...ALERT_MAIL, idempotencyKey: "three" }),
    });
    expect(rest.status).toBe(429);
  });

  test("counts each surface per caller and route, the REST deletion gate", async () => {
    const api = openApi();
    await api.sender.send(ALERT_MAIL);
    await api.app.request("/v1/messages/missing", {
      headers: { authorization: `Bearer ${HUB_TOKEN}` },
    });
    const text = await api.metrics.register.metrics();
    expect(text).toContain(
      'mail_api_requests_total{surface="trpc",operation="send",client_id="alert-dashboard",service="mail"} 1',
    );
    expect(text).toContain(
      'mail_api_requests_total{surface="rest",operation="receipt",client_id="alert-dashboard",service="mail"} 1',
    );
  });

  test("a transport failure is unreachable: the send's outcome is unknown", async () => {
    const sender = createMailSender({
      baseUrl: "http://mail.test",
      token: HUB_TOKEN,
      fetch: async () => {
        throw new TypeError("connection refused");
      },
    });
    await expect(sender.send(ALERT_MAIL)).rejects.toMatchObject({
      kind: "unreachable",
      status: undefined,
    });
  });
});

describe("RFC 5322 attachment support", () => {
  test("synthesizes valid MIME with a message/rfc822 attachment", async () => {
    const rawEml = [
      "From: Spammer <spam@example.com>",
      "To: Victim <victim@example.com>",
      "Subject: Unmodified spam sample",
      "Message-ID: <sample-1@example.com>",
      "MIME-Version: 1.0",
      "Content-Type: text/plain; charset=utf-8",
      "",
      "Original spam body line 1.",
      "",
    ].join("\r\n");

    const api = openApi();
    const receipt = await api.sender.send({
      to: ["abuse@example.com"],
      from: "Antispam <alerts@sjer.red>",
      subject: "Spam report",
      plainBody: "Attached is the unmodified RFC 5322 spam message.",
      attachments: [
        {
          filename: "spam-sample.eml",
          contentType: "message/rfc822",
          contentBase64: Buffer.from(rawEml, "utf8").toString("base64"),
        },
      ],
    });

    const stored = storedMessage(api.store, receipt.id);
    expect(stored.rawMime).toContain("Content-Type: message/rfc822");
    expect(stored.rawMime).toContain("spam-sample.eml");
    expect(stored.rawMime).toContain(rawEml);

    const parsed = await PostalMime.parse(stored.rawMime, {
      forceRfc822Attachments: true,
    });
    expect(parsed.attachments).toHaveLength(1);
    const [attachment] = parsed.attachments;
    expect(attachment).toMatchObject({
      filename: "spam-sample.eml",
      mimeType: "message/rfc822",
    });
    const decoded =
      attachment === undefined
        ? ""
        : new TextDecoder().decode(
            typeof attachment.content === "string"
              ? new TextEncoder().encode(attachment.content)
              : attachment.content,
          );
    expect(decoded).toBe(rawEml);
  });

  test("rejects attachment filenames with CR/LF or path separators and contentType with CR/LF", () => {
    const base = {
      to: ["abuse@example.com"],
      from: "Antispam <alerts@sjer.red>",
      subject: "Spam report",
      plainBody: "See attachment.",
    };
    const validContentBase64 = Buffer.from("hello", "utf8").toString("base64");

    for (const badFilename of [
      "../evil.eml",
      "dir/sample.eml",
      String.raw`dir\sample.eml`,
      "bad\r\nname.eml",
      "bad\nname.eml",
    ]) {
      expect(
        SendMessageRequestSchema.safeParse({
          ...base,
          attachments: [
            {
              filename: badFilename,
              contentType: "message/rfc822",
              contentBase64: validContentBase64,
            },
          ],
        }).success,
      ).toBe(false);
    }

    for (const badContentType of [
      "message/rfc822\r\nX-Injected: 1",
      "message/rfc822\nX-Injected: 1",
    ]) {
      expect(
        SendMessageRequestSchema.safeParse({
          ...base,
          attachments: [
            {
              filename: "sample.eml",
              contentType: badContentType,
              contentBase64: validContentBase64,
            },
          ],
        }).success,
      ).toBe(false);
    }
  });
});
