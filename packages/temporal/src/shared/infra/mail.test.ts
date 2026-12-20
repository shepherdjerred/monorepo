import { MailCallError, type MailFetch } from "@shepherdjerred/mail/sender";
import { DEFAULT_MAIL_SETTINGS } from "@shepherdjerred/mail/server/config.ts";
import { createApiServer } from "@shepherdjerred/mail/server/http-api.ts";
import { createMailMetrics } from "@shepherdjerred/mail/server/metrics.ts";
import { MailStore } from "@shepherdjerred/mail/server/store.ts";
import { describe, expect, it } from "vitest";
import {
  type MailConfig,
  readMailConfigFromEnv,
  sendMailEmail,
} from "./mail.ts";

type CapturedCall = {
  url: URL;
  headers: Headers;
};

function createMailHarness(options?: {
  readonly allowedFromDomains?: readonly string[];
}): {
  readonly store: MailStore;
  readonly metrics: ReturnType<typeof createMailMetrics>;
  readonly calls: CapturedCall[];
  readonly queued: () => number;
  readonly config: MailConfig;
} {
  const store = MailStore.open(":memory:");
  const metrics = createMailMetrics();
  let queuedCount = 0;
  const server = createApiServer({
    store,
    clients: {
      temporal: {
        token: "test-token",
        allowedFromDomains: [
          ...(options?.allowedFromDomains ?? ["example.com", "sjer.red"]),
        ],
      },
    },
    getSettings: async () => DEFAULT_MAIL_SETTINGS,
    onMessageQueued: () => {
      queuedCount += 1;
    },
    metrics,
  });
  const calls: CapturedCall[] = [];
  const transport: MailFetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input);
    calls.push({ url, headers: new Headers(init?.headers) });
    return server.app.request(input, init);
  };
  return {
    store,
    metrics,
    calls,
    queued: () => queuedCount,
    config: {
      baseUrl: "https://mail.example.com/",
      token: "test-token",
      fetch: transport,
    },
  };
}

describe("sendMailEmail", () => {
  it("sends over /trpc/messages.send with Bearer auth, increments tRPC metrics, and returns the message id", async () => {
    const harness = createMailHarness();

    const result = await sendMailEmail(
      {
        to: "to@example.com",
        from: "from@example.com",
        subject: "hi",
        htmlBody: "<p>hi</p>",
        tag: "test",
        idempotencyKey: "run-1",
      },
      harness.config,
    );

    expect(result.recipientId).toBe("unknown");
    expect(result.subject).toBe("hi");
    expect(result.tag).toBe("test");
    expect(result.messageId.length).toBeGreaterThan(0);

    expect(harness.calls).toHaveLength(1);
    const call = harness.calls[0];
    if (call === undefined) {
      throw new TypeError("expected exactly one fetch call");
    }
    expect(call.url.origin).toBe("https://mail.example.com");
    expect(call.url.pathname).toBe("/trpc/messages.send");
    expect(call.headers.get("authorization")).toBe("Bearer test-token");
    expect(call.headers.get("host")).toBeNull();

    const stored = harness.store.getMessageDetail(result.messageId);
    expect(stored).toMatchObject({
      clientId: "temporal",
      recipients: ["to@example.com"],
      mailFrom: "from@example.com",
      subject: "hi",
      htmlBody: "<p>hi</p>",
      tag: "test",
      idempotencyKey: "run-1",
    });

    const renderedMetrics = await harness.metrics.register.metrics();
    expect(renderedMetrics).toContain(
      'mail_api_requests_total{surface="trpc",operation="send",client_id="temporal",service="mail"} 1',
    );
    expect(renderedMetrics).not.toContain('surface="rest"');
  });

  it("deduplicates replays with the same idempotencyKey and returns the same message id", async () => {
    const harness = createMailHarness();
    const message = {
      to: "to@example.com",
      from: "from@example.com",
      subject: "hi",
      htmlBody: "<p>hi</p>",
      tag: "test",
      idempotencyKey: "run-dedup",
    };

    const first = await sendMailEmail(message, harness.config);
    const replay = await sendMailEmail(message, harness.config);

    expect(replay.messageId).toBe(first.messageId);
    expect(replay.recipientId).toBe("unknown");
    expect(harness.queued()).toBe(1);
  });

  it("sends plainBody, messageId, and stable report headers when provided", async () => {
    const harness = createMailHarness();

    const result = await sendMailEmail(
      {
        to: "to@example.com",
        from: "from@example.com",
        subject: "[OK] report",
        htmlBody: "<p>ok</p>",
        plainBody: "ok\n",
        messageId: "<report-run-1@sjer.red>",
        headers: { "X-Report-Run-ID": "report:run-1" },
        tag: "report",
      },
      harness.config,
    );

    const stored = harness.store.getMessageDetail(result.messageId);
    expect(stored).toMatchObject({
      plainBody: "ok\n",
      rfcMessageId: "<report-run-1@sjer.red>",
      tag: "report",
    });
    expect(stored?.headers).toMatchObject({
      "x-report-run-id": "report:run-1",
    });
  });

  it("handles RFC 5322 display-name senders with semantic @sjer.red recipients", async () => {
    const harness = createMailHarness();

    const result = await sendMailEmail(
      {
        to: "ops@sjer.red",
        from: "Homelab Audit <ops@sjer.red>",
        subject: "Homelab check: All clear",
        htmlBody: "<p>clear</p>",
        tag: "homelab-audit",
      },
      harness.config,
    );

    expect(result.recipientId).toBe("unknown");
    const stored = harness.store.getMessageDetail(result.messageId);
    expect(stored).toMatchObject({
      recipients: ["ops@sjer.red"],
      fromHeader: "Homelab Audit <ops@sjer.red>",
      subject: "Homelab check: All clear",
    });
  });
});

describe("sendMailEmail failures and env config", () => {
  it("throws MailCallError on refusals, 5xx errors, and unreachable transport", async () => {
    const harness = createMailHarness({ allowedFromDomains: ["sjer.red"] });

    await expect(
      sendMailEmail(
        {
          to: "to@example.com",
          from: "from@sjer.red",
          subject: "hi",
          htmlBody: "<p>hi</p>",
          tag: "test",
        },
        { ...harness.config, token: "wrong-token" },
      ),
    ).rejects.toSatisfy(
      (error: unknown) =>
        error instanceof MailCallError &&
        error.kind === "unauthorized" &&
        error.status === 401 &&
        error.message.includes("Mail API returned 401"),
    );

    await expect(
      sendMailEmail(
        {
          to: "to@example.com",
          from: "from@evil.example",
          subject: "hi",
          htmlBody: "<p>hi</p>",
          tag: "test",
        },
        harness.config,
      ),
    ).rejects.toSatisfy(
      (error: unknown) =>
        error instanceof MailCallError &&
        error.kind === "forbidden" &&
        error.status === 403,
    );

    const failingServer = createApiServer({
      store: MailStore.open(":memory:"),
      clients: {
        temporal: { token: "test-token", allowedFromDomains: ["example.com"] },
      },
      getSettings: async () => {
        throw new Error("settings store unavailable");
      },
      onMessageQueued: () => {
        // Never reached when getSettings throws.
      },
    });
    await expect(
      sendMailEmail(
        {
          to: "to@example.com",
          from: "from@example.com",
          subject: "hi",
          htmlBody: "<p>hi</p>",
          tag: "test",
        },
        {
          baseUrl: "https://mail.example.com",
          token: "test-token",
          fetch: async (input, init) => failingServer.app.request(input, init),
        },
      ),
    ).rejects.toSatisfy(
      (error: unknown) =>
        error instanceof MailCallError &&
        error.kind === "failed" &&
        error.status === 500 &&
        error.message.includes("Mail API returned 500"),
    );

    await expect(
      sendMailEmail(
        {
          to: "to@example.com",
          from: "from@example.com",
          subject: "hi",
          htmlBody: "<p>hi</p>",
          tag: "test",
        },
        {
          baseUrl: "https://mail.example.com",
          token: "test-token",
          fetch: async () => new Response("bad gateway", { status: 502 }),
        },
      ),
    ).rejects.toSatisfy(
      (error: unknown) =>
        error instanceof MailCallError &&
        error.kind === "unreachable" &&
        error.status === undefined,
    );

    await expect(
      sendMailEmail(
        {
          to: "to@example.com",
          from: "from@example.com",
          subject: "hi",
          htmlBody: "<p>hi</p>",
          tag: "test",
        },
        {
          baseUrl: "https://mail.example.com",
          token: "test-token",
          fetch: async () => {
            throw new TypeError("connection refused");
          },
        },
      ),
    ).rejects.toSatisfy(
      (error: unknown) =>
        error instanceof MailCallError &&
        error.kind === "unreachable" &&
        error.status === undefined,
    );
  });

  it("propagates caller AbortSignal to abandon in-flight sends", async () => {
    const controller = new AbortController();
    controller.abort(new Error("lease expired"));

    await expect(
      sendMailEmail(
        {
          to: "to@example.com",
          from: "from@example.com",
          subject: "hi",
          htmlBody: "<p>hi</p>",
          tag: "test",
          signal: controller.signal,
        },
        {
          baseUrl: "https://mail.example.com",
          token: "test-token",
          fetch: async (_input, init) => {
            if (init?.signal?.aborted === true) {
              throw new DOMException(
                "The operation was aborted.",
                "AbortError",
              );
            }
            return new Response("unexpected", { status: 500 });
          },
        },
      ),
    ).rejects.toSatisfy(
      (error: unknown) =>
        error instanceof MailCallError && error.kind === "unreachable",
    );
  });

  it("requires MAIL_API_URL and MAIL_API_TOKEN from environment", () => {
    expect(() => readMailConfigFromEnv({})).toThrow(
      "Missing email configuration: MAIL_API_URL, MAIL_API_TOKEN",
    );
    expect(
      readMailConfigFromEnv({
        MAIL_API_URL: "http://mail.mail.svc:7371/",
        MAIL_API_TOKEN: "secret-token",
      }),
    ).toEqual({
      baseUrl: "http://mail.mail.svc:7371",
      token: "secret-token",
    });
  });
});
