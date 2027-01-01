import { expect, test } from "vitest";
import { MailboxClient, MailboxClientError, type FetchLike } from "./client.ts";
import { toIncomingEmail, type MailboxEvent } from "./schemas.ts";

function jsonResponse(body: unknown, status = 200): Response {
  return Response.json(body, { status });
}

function requestUrl(input: string | URL | Request): string {
  if (typeof input === "string") {
    return input;
  }
  return input instanceof URL ? input.href : input.url;
}

function requestBody(body: RequestInit["body"]): string {
  return typeof body === "string" ? body : "";
}

test("listAccounts sends bearer token and parses accounts", async () => {
  const seen: { url: string; auth: string | null; method: string }[] = [];
  const fetchMock: FetchLike = (input, init) => {
    const headers = new Headers(init?.headers);
    seen.push({
      url: requestUrl(input),
      auth: headers.get("Authorization"),
      method: init?.method ?? "GET",
    });
    return Promise.resolve(
      jsonResponse({
        result: {
          data: [
            {
              id: "acct-1",
              emailAddress: "jerred@sjer.red",
              provider: "fastmail",
            },
          ],
        },
      }),
    );
  };

  const client = new MailboxClient({
    baseUrl: "http://mailbox.local:7496/",
    token: "secret-antispam-token",
    fetch: fetchMock,
  });

  const accounts = await client.listAccounts();
  expect(accounts).toEqual([
    {
      id: "acct-1",
      emailAddress: "jerred@sjer.red",
      provider: "fastmail",
    },
  ]);
  expect(seen).toEqual([
    {
      url: "http://mailbox.local:7496/trpc/accounts.list",
      auth: "Bearer secret-antispam-token",
      method: "GET",
    },
  ]);
});

test("listEventsSince serializes bigint cursor and parses events", async () => {
  let requestedUrl = "";
  const client = new MailboxClient({
    baseUrl: "http://mailbox.local:7496",
    fetch: (input) => {
      requestedUrl = requestUrl(input);
      return Promise.resolve(
        jsonResponse({
          result: {
            data: {
              events: [
                {
                  eventSeq: "42",
                  type: "message.arrived",
                  accountId: "acct-1",
                  messageId: "msg-1",
                },
              ],
            },
          },
        }),
      );
    },
  });

  const events = await client.listEventsSince(41n, 25);
  expect(requestedUrl).toContain("/trpc/events.since?input=");
  const parsedQuery = new URL(requestedUrl).searchParams.get("input");
  expect(parsedQuery).toBe(JSON.stringify({ sinceEventSeq: "41", limit: 25 }));
  expect(events).toHaveLength(1);
  expect(events[0]?.eventSeq).toBe(42n);
  expect(events[0]?.type).toBe("message.arrived");
});

test("getMessage returns null on NOT_FOUND and converts to IncomingEmail", async () => {
  const client = new MailboxClient({
    baseUrl: "http://mailbox.local:7496",
    fetch: (input) => {
      const url = requestUrl(input);
      if (url.includes("missing-id")) {
        return Promise.resolve(
          jsonResponse(
            {
              error: {
                message: "Message not found",
                data: { code: "NOT_FOUND", httpStatus: 404 },
              },
            },
            404,
          ),
        );
      }
      return Promise.resolve(
        jsonResponse({
          result: {
            data: {
              id: "msg-1",
              accountId: "acct-1",
              folderPath: "INBOX",
              subject: "Hello",
              fromAddress: "sender@example.com",
              toAddresses: ["contact@sjer.red"],
              deliveredTo: "contact@sjer.red",
              receivedAt: "2026-01-01T00:00:00.000Z",
              excerptText: "Quick question",
              eventSeq: "99",
            },
          },
        }),
      );
    },
  });

  expect(await client.getMessage("missing-id")).toBeNull();
  const message = await client.getMessage("msg-1");
  expect(message).not.toBeNull();
  if (message !== null) {
    const incoming = toIncomingEmail(message);
    expect(incoming.eventSeq).toBe(99n);
    expect(incoming.deliveredTo).toBe("contact@sjer.red");
  }
});

test("moveMessage posts move-only mutation to /trpc/actions.moveMessage", async () => {
  let capturedBody = "";
  let capturedMethod = "";
  let capturedUrl = "";
  const client = new MailboxClient({
    baseUrl: "http://mailbox.local:7496",
    token: "tok",
    fetch: (input, init) => {
      capturedUrl = requestUrl(input);
      capturedMethod = init?.method ?? "";
      capturedBody = requestBody(init?.body);
      return Promise.resolve(
        jsonResponse({ result: { data: { actionId: "act-123" } } }),
      );
    },
  });

  const result = await client.moveMessage({
    idempotencyKey: "antispam:v1:msg-1",
    accountId: "acct-1",
    messageId: "msg-1",
    targetFolder: "Suspected Spam",
    reason: "Cold sales outreach",
  });

  expect(result).toEqual({ actionId: "act-123" });
  expect(capturedMethod).toBe("POST");
  expect(capturedUrl).toBe(
    "http://mailbox.local:7496/trpc/actions.moveMessage",
  );
  expect(JSON.parse(capturedBody)).toEqual({
    idempotencyKey: "antispam:v1:msg-1",
    accountId: "acct-1",
    messageId: "msg-1",
    targetFolder: "Suspected Spam",
    reason: "Cold sales outreach",
  });
});

test("throws MailboxClientError on non-404 tRPC error", async () => {
  const client = new MailboxClient({
    baseUrl: "http://mailbox.local:7496",
    fetch: () =>
      Promise.resolve(
        jsonResponse(
          {
            error: {
              message: "Forbidden scope",
              data: { code: "FORBIDDEN", httpStatus: 403 },
            },
          },
          403,
        ),
      ),
  });

  await expect(client.listMessages()).rejects.toThrow(MailboxClientError);
});

test("streamEvents parses chunked SSE id/data frames and ignores comments", async () => {
  const encoder = new TextEncoder();
  const chunks = [
    ": keepalive\n\nid: 10\n",
    'data: {"type":"message.arrived","accountId":"acct-1",',
    '"messageId":"msg-10"}\n\n',
    'id: 11\ndata: {"eventSeq":"11","type":"message.moved","accountId":"acct-1","messageId":"msg-10","fromFolderPath":"Suspected Spam","toFolderPath":"INBOX"}\n\n',
  ];

  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) {
        controller.enqueue(encoder.encode(chunk));
      }
      controller.close();
    },
  });

  let capturedUrl = "";
  const client = new MailboxClient({
    baseUrl: "http://mailbox.local:7496",
    token: "sse-token",
    fetch: (input) => {
      capturedUrl = requestUrl(input);
      return Promise.resolve(
        new Response(stream, {
          status: 200,
          headers: { "Content-Type": "text/event-stream" },
        }),
      );
    },
  });

  const received: MailboxEvent[] = [];
  await client.streamEvents(9n, (event) => {
    received.push(event);
  });

  expect(capturedUrl).toBe("http://mailbox.local:7496/v1/events?since=9");
  expect(received).toHaveLength(2);
  expect(received[0]?.eventSeq).toBe(10n);
  expect(received[0]?.type).toBe("message.arrived");
  expect(received[1]?.eventSeq).toBe(11n);
  expect(received[1]?.toFolderPath).toBe("INBOX");
});

test("parses mailbox wire shapes (kind, object xSpamHeadersJson, actionLog.id)", async () => {
  const client = new MailboxClient({
    baseUrl: "http://mailbox.local:7496",
    fetch: (input) => {
      const url = requestUrl(input);
      if (url.includes("events.since")) {
        return Promise.resolve(
          jsonResponse({
            result: {
              data: [
                {
                  eventSeq: "55",
                  kind: "message.arrived",
                  accountId: "acct-1",
                  messageId: "msg-55",
                  fromFolderPath: null,
                  toFolderPath: "INBOX",
                  createdAt: "2026-12-31T00:00:00.000Z",
                },
              ],
            },
          }),
        );
      }
      if (url.includes("messages.get")) {
        return Promise.resolve(
          jsonResponse({
            result: {
              data: {
                id: "msg-55",
                accountId: "acct-1",
                folderPath: "INBOX",
                subject: "Wire test",
                fromAddress: "sender@example.com",
                toAddresses: ["me@example.com"],
                receivedAt: "2026-12-31T00:00:00.000Z",
                xSpamHeadersJson: { "X-Spam-Score": ["5.0"] },
                eventSeq: "55",
              },
            },
          }),
        );
      }
      return Promise.resolve(
        jsonResponse({
          result: {
            data: {
              deduplicated: false,
              actionLog: { id: "log-99" },
            },
          },
        }),
      );
    },
  });

  const events = await client.listEventsSince(54n);
  expect(events[0]?.type).toBe("message.arrived");
  expect(events[0]?.occurredAt).toBe("2026-12-31T00:00:00.000Z");

  const msg = await client.getMessage("msg-55");
  expect(msg?.xSpamHeadersJson).toBe(
    JSON.stringify({ "X-Spam-Score": ["5.0"] }),
  );

  const moved = await client.moveMessage({
    idempotencyKey: "k1",
    accountId: "acct-1",
    messageId: "msg-55",
    targetFolder: "Suspected Spam",
    reason: "spam",
  });
  expect(moved).toEqual({ actionId: "log-99" });
});
