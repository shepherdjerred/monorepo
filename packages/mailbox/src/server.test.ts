import { createTRPCClient, routerType, httpBatchLink } from "@trpc/client";
import { describe, expect, test } from "vitest";
import type { MailboxRouter } from "./server/router.ts";
import { createMailboxTestFixture } from "./server-test-helpers.ts";
import { createHandler } from "./server.ts";

function makeClient(baseUrl: string, token?: string) {
  return createTRPCClient({
    router: routerType<MailboxRouter>(),
    links: [
      httpBatchLink({
        url: `${baseUrl}/trpc`,
        headers: () =>
          token === undefined ? {} : { authorization: `Bearer ${token}` },
      }),
    ],
  });
}

test("serves health, readiness, metrics, and 404 fallback", async () => {
  const { handle } = createHandler();
  const [health, ready, metrics, missing] = await Promise.all([
    handle(new Request("http://localhost/healthz")),
    handle(new Request("http://localhost/readyz")),
    handle(new Request("http://localhost/metrics")),
    handle(new Request("http://localhost/")),
  ]);
  expect([health.status, ready.status, metrics.status, missing.status]).toEqual(
    [200, 200, 200, 404],
  );
  expect(await health.text()).toBe("ok");
  expect(await metrics.text()).toContain("mailbox_http_requests_total");
});

async function setupServerFixture() {
  const fixture = await createMailboxTestFixture([
    {
      uid: 101,
      raw: [
        "From: alerts@chase.com",
        "To: root@sjer.red",
        "Message-ID: <chase-1@chase.com>",
        "Subject: Card Purchase $42.00",
        "Date: Sat, 26 Dec 2026 16:00:00 +0000",
        "",
        "You made a purchase of $42.00 at Trader Joes.",
      ].join("\r\n"),
    },
  ]);

  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch: fixture.handle,
  });
  const baseUrl = `http://127.0.0.1:${String(server.port)}`;
  const message = fixture.insertedMessages[0];
  if (message === undefined) {
    throw new Error("Expected seeded test message");
  }
  return {
    ...fixture,
    baseUrl,
    message,
    close: () => server.stop(),
  };
}

describe("scoped tRPC API and SSE /v1/events", () => {
  test("finance read_only token can read tRPC + SSE but is FORBIDDEN on actions.moveMessage", async () => {
    const { handle, baseUrl, message, close } = await setupServerFixture();
    try {
      const financeClient = makeClient(baseUrl, "finance-ro-token");

      const accounts = await financeClient.accounts.list.query();
      expect(accounts).toHaveLength(1);
      expect(accounts[0]?.emailAddress).toBe("root@sjer.red");

      const messages = await financeClient.messages.list.query({
        accountId: "acct-1",
      });
      expect(messages).toHaveLength(1);
      expect(messages[0]?.subject).toBe("Card Purchase $42.00");

      const fetched = await financeClient.messages.get.query({
        messageId: message.id,
      });
      expect(fetched.excerptText).toContain("Trader Joes");

      const events = await financeClient.events.since.query({
        sinceEventSeq: "0",
      });
      expect(events).toHaveLength(1);
      expect(events[0]?.eventSeq).toBe("1");

      await expect(
        financeClient.actions.moveMessage.mutate({
          idempotencyKey: "move-idem-0",
          accountId: "acct-1",
          messageId: message.id,
          targetFolder: "Suspected Spam",
          reason: "unauthorized attempt",
        }),
      ).rejects.toThrow(/read_move_only/u);

      const sseResponse = await handle(
        new Request("http://localhost/v1/events?since=0&once=1", {
          headers: { authorization: "Bearer finance-ro-token" },
        }),
      );
      expect(sseResponse.status).toBe(200);
      expect(sseResponse.headers.get("content-type")).toContain(
        "text/event-stream",
      );
      const sseText = await sseResponse.text();
      expect(sseText).toContain("id: 1");
      expect(sseText).toContain("event: message.arrived");
      expect(sseText).toContain(message.id);
    } finally {
      await close();
    }
  });

  test("antispam read_move_only token can move idempotently with MailboxActionLog and SSE catches up", async () => {
    const { handle, baseUrl, message, close } = await setupServerFixture();
    try {
      const antispamClient = makeClient(baseUrl, "antispam-rw-token");

      const first = await antispamClient.actions.moveMessage.mutate({
        idempotencyKey: "move-idem-1",
        accountId: "acct-1",
        messageId: message.id,
        targetFolder: "Suspected Spam",
        reason: "high spam confidence",
      });
      expect(first.deduplicated).toBe(false);
      expect(first.actionLog.actorConsumerId).toBe("antispam");
      expect(first.actionLog.previousFolder).toBe("INBOX");
      expect(first.actionLog.targetFolder).toBe("Suspected Spam");

      const second = await antispamClient.actions.moveMessage.mutate({
        idempotencyKey: "move-idem-1",
        accountId: "acct-1",
        messageId: message.id,
        targetFolder: "Suspected Spam",
        reason: "high spam confidence",
      });
      expect(second.deduplicated).toBe(true);
      expect(second.actionLog.id).toBe(first.actionLog.id);

      const logs = await antispamClient.actions.listLog.query({
        accountId: "acct-1",
      });
      expect(logs).toHaveLength(1);

      const sseResponse = await handle(
        new Request("http://localhost/v1/events?since=1&once=1", {
          headers: { authorization: "Bearer antispam-rw-token" },
        }),
      );
      expect(sseResponse.status).toBe(200);
      const sseText = await sseResponse.text();
      expect(sseText).not.toContain("id: 1\n");
      expect(sseText).toContain("id: 2");
      expect(sseText).toContain("event: message.moved");
    } finally {
      await close();
    }
  });

  test("rejects unauthenticated requests to /v1/events", async () => {
    const { handle, close } = await setupServerFixture();
    try {
      const response = await handle(
        new Request("http://localhost/v1/events?since=0&once=1"),
      );
      expect(response.status).toBe(401);
    } finally {
      await close();
    }
  });

  test("drains >500 stored events in pages with zero gaps before delivering live events", async () => {
    const backlogCount = 550;
    const emails = Array.from({ length: backlogCount }, (_, idx) => {
      const n = idx + 1;
      return {
        uid: n,
        raw: [
          "From: receipts@example.com",
          "To: root@sjer.red",
          `Message-ID: <backlog-${String(n)}@example.com>`,
          `Subject: Receipt #${String(n)}`,
          "Date: Sat, 26 Dec 2026 16:00:00 +0000",
          "",
          `Body #${String(n)}`,
        ].join("\r\n"),
      };
    });

    const { handle, store, eventHub } = await createMailboxTestFixture(emails);
    const controller = new AbortController();
    const response = await handle(
      new Request("http://localhost/v1/events?since=0", {
        headers: { authorization: "Bearer finance-ro-token" },
        signal: controller.signal,
      }),
    );
    expect(response.status).toBe(200);
    if (response.body === null) {
      throw new Error("Expected SSE response body");
    }

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    const seenIds: number[] = [];
    let buffer = "";
    let livePublished = false;

    const collectIds = () => {
      const frames = buffer.split("\n\n");
      buffer = frames.pop() ?? "";
      for (const frame of frames) {
        const match = /^id:\s*(\d+)$/mu.exec(frame);
        if (match?.[1] !== undefined) {
          seenIds.push(Number.parseInt(match[1], 10));
        }
      }
    };

    while (seenIds.length < backlogCount + 1) {
      const { value, done } = await reader.read();
      if (done) {
        break;
      }
      buffer += decoder.decode(value, { stream: true });
      collectIds();

      if (!livePublished && seenIds.length >= backlogCount) {
        livePublished = true;
        const inbox = await store.getOrCreateFolder("acct-1", "INBOX", "idle");
        const { event } = await store.insertMessageWithEvent({
          accountId: "acct-1",
          folderId: inbox.id,
          folderPath: "INBOX",
          currentUid: backlogCount + 1,
          s3RawKey: "mailbox/acct-1/live-551.eml",
          rawBody: null,
          parsed: {
            stableKey: "rfc:<live-551@example.com>",
            rfcMessageId: "<live-551@example.com>",
            gmailMessageId: null,
            subject: "Live Receipt #551",
            fromAddress: "receipts@example.com",
            toAddresses: ["root@sjer.red"],
            receivedAt: new Date("2026-12-26T16:30:00.000Z"),
            excerptText: "Live event after backlog",
            replyTo: null,
            returnPath: null,
            deliveredTo: null,
            inReplyTo: null,
            referencesHeader: null,
            authenticationResults: null,
            listUnsubscribe: null,
            listId: null,
            xSpamHeaders: {},
            contentSha256: "live-551-sha256",
            bodyText: "Live event after backlog",
          },
        });
        await eventHub.publish(event);
      }
    }

    controller.abort();
    await reader.cancel();

    expect(seenIds).toHaveLength(backlogCount + 1);
    expect(seenIds[0]).toBe(1);
    expect(seenIds[backlogCount - 1]).toBe(backlogCount);
    expect(seenIds[backlogCount]).toBe(backlogCount + 1);
    for (let i = 0; i < seenIds.length; i += 1) {
      expect(seenIds[i]).toBe(i + 1);
    }
  });
});
