import { DEFAULT_MAIL_SETTINGS } from "@shepherdjerred/mail/server/config.ts";
import { createApiServer } from "@shepherdjerred/mail/server/http-api.ts";
import { MailStore } from "@shepherdjerred/mail/server/store.ts";
import { expect, test } from "vitest";
import type { FetchTransport } from "./http.ts";
import { createNotificationTransport } from "./notification-transport.ts";

const message = {
  channel: "email",
  recipient: "fixture@example.com",
  subject: "Fixture",
  text: "Fixture body",
  idempotencyKey: "notification1",
} satisfies Parameters<ReturnType<typeof createNotificationTransport>>[0];

const config = {
  mail: {
    baseUrl: "https://mail.example.com",
    token: "fixture-secret",
    from: "media@example.com",
  },
};

/** The real mail submission API, in memory, as Media's HTTP transport. */
function mailApi(): {
  readonly store: MailStore;
  readonly transport: FetchTransport;
  readonly requests: { url: URL; init: RequestInit }[];
} {
  const store = MailStore.open(":memory:");
  const server = createApiServer({
    store,
    clients: {
      media: { token: "fixture-secret", allowedFromDomains: ["example.com"] },
    },
    getSettings: async () => DEFAULT_MAIL_SETTINGS,
    onMessageQueued: () => {
      // No relay runs in this test.
    },
  });
  const requests: { url: URL; init: RequestInit }[] = [];
  return {
    store,
    requests,
    transport: async (url, init) => {
      requests.push({ url, init });
      return server.app.request(url, init);
    },
  };
}

test("Mail acceptance sends through the typed client with Bearer auth and returns the message id", async () => {
  const api = mailApi();
  const send = createNotificationTransport(config, api.transport);
  const { receipt } = await send(message);

  expect(api.requests).toHaveLength(1);
  const [request] = api.requests;
  expect(request?.url.origin).toBe("https://mail.example.com");
  expect(request?.url.pathname).toBe("/trpc/messages.send");
  expect(request?.init.redirect).toBe("manual");
  const headers = new Headers(request?.init.headers);
  expect(headers.get("authorization")).toBe("Bearer fixture-secret");
  expect(headers.get("host")).toBeNull();

  const stored = api.store.getMessageDetail(receipt);
  expect(stored).toMatchObject({
    clientId: "media",
    recipients: ["fixture@example.com"],
    mailFrom: "media@example.com",
    subject: "Fixture",
    plainBody: "Fixture body",
    tag: "media-notification1",
    idempotencyKey: "notification1",
  });

  // A replay of the same attempt is the same message.
  await expect(send(message)).resolves.toEqual({ receipt });
});

test("Mail refusals and ambiguous answers keep Media's failure kinds", async () => {
  const refused = createNotificationTransport(
    { mail: { ...config.mail, from: "not a mailbox" } },
    mailApi().transport,
  );
  await expect(refused(message)).rejects.toMatchObject({
    service: "mail",
    kind: "interaction-required",
    status: 400,
  });

  const unauthorized = createNotificationTransport(
    { mail: { ...config.mail, token: "wrong" } },
    mailApi().transport,
  );
  await expect(unauthorized(message)).rejects.toMatchObject({
    service: "mail",
    kind: "authentication",
    status: 401,
  });

  const ambiguous = createNotificationTransport(config, async () =>
    Response.json({ id: "" }, { status: 200 }),
  );
  await expect(ambiguous(message)).rejects.toMatchObject({
    service: "mail",
    kind: "outcome-unknown",
  });

  const unreachable = createNotificationTransport(config, async () => {
    throw new TypeError("connection refused");
  });
  await expect(unreachable(message)).rejects.toMatchObject({
    service: "mail",
    kind: "outcome-unknown",
  });
});

test("Discord creates the linked user's DM and disables mention expansion", async () => {
  const send = createNotificationTransport(
    { discord: { botToken: "fixture-secret" } },
    async (url, init) => {
      expect(new Headers(init.headers).get("authorization")).toBe(
        "Bot fixture-secret",
      );
      if (url.pathname.endsWith("users/@me/channels")) {
        expect(init.body).toBe(JSON.stringify({ recipient_id: "123" }));
        return Response.json({ id: "456" });
      }
      expect(url.pathname).toBe("/api/v10/channels/456/messages");
      if (typeof init.body !== "string")
        throw new TypeError("Expected JSON body");
      expect(JSON.parse(init.body)).toMatchObject({
        allowed_mentions: { parse: [] },
        enforce_nonce: true,
      });
      return Response.json({ id: "789" });
    },
  );
  await expect(
    send({ ...message, channel: "discord", recipient: "123" }),
  ).resolves.toEqual({ receipt: "discord:456:789" });
  await expect(createNotificationTransport({})(message)).rejects.toMatchObject({
    kind: "interaction-required",
  });
});
