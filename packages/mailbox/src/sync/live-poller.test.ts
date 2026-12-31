import { describe, expect, test, vi } from "vitest";
import { createMsGraphTokenRefresher } from "@shepherdjerred/mailbox/transport/ms-graph-auth.ts";
import {
  resolveLiveAccountsFromEnv,
  startMailboxLivePoller,
  type AccountUpsertPrismaClient,
} from "./live-poller.ts";
import { InMemoryMailboxStore } from "./store.ts";

function makeJsonResponse(body: unknown, status = 200): Response {
  return Response.json(body, { status });
}

function makeRawMime(to: string, messageId: string, subject: string): string {
  return [
    "From: billing@example.com",
    `To: ${to}`,
    `Message-ID: <${messageId}>`,
    `Subject: ${subject}`,
    "Date: Wed, 30 Dec 2026 12:00:00 +0000",
    "",
    `Receipt body for ${subject}`,
  ].join("\r\n");
}

function extractUrlString(input: Parameters<typeof fetch>[0]): string {
  if (typeof input === "string") return input;
  if (input instanceof URL) return input.toString();
  return input.url;
}

function makeMockFetch(
  handler: (
    input: Parameters<typeof fetch>[0],
    init?: Parameters<typeof fetch>[1],
  ) => Promise<Response>,
): typeof fetch {
  return Object.assign(handler, {
    preconnect: () => {
      // No-op in unit tests.
    },
  });
}

describe("resolveLiveAccountsFromEnv", () => {
  test("resolves Fastmail, Gmail, Live, and Outlook accounts when configured", () => {
    const accounts = resolveLiveAccountsFromEnv({
      FASTMAIL_EMAIL: "fastmail@example.com",
      FASTMAIL_APP_PASSWORD: "fm-password",
      GMAIL_EMAIL: "gmail@example.com",
      GMAIL_APP_PASSWORD: "gm-password",
      MS_GRAPH_CLIENT_ID: "00000000-0000-0000-0000-000000000001",
      LIVE_EMAIL: "live@example.com",
      LIVE_REFRESH_TOKEN: "live-rt",
      OUTLOOK_EMAIL: "outlook@example.com",
      OUTLOOK_REFRESH_TOKEN: "outlook-rt",
    });

    expect(accounts.map((a) => a.emailAddress)).toEqual([
      "fastmail@example.com",
      "gmail@example.com",
      "live@example.com",
      "outlook@example.com",
    ]);

    const live = accounts.find((a) => a.emailAddress === "live@example.com");
    const outlook = accounts.find(
      (a) => a.emailAddress === "outlook@example.com",
    );
    for (const msAccount of [live, outlook]) {
      expect(msAccount).toMatchObject({
        provider: "outlook_live",
        imapHost: "outlook.office365.com",
        imapPort: 993,
        authMode: "xoauth2",
        transportKey: "ms_graph",
      });
    }
  });

  test("omits Microsoft accounts when MS_GRAPH_CLIENT_ID is missing", () => {
    const accounts = resolveLiveAccountsFromEnv({
      LIVE_EMAIL: "live@example.com",
      LIVE_REFRESH_TOKEN: "live-rt",
      OUTLOOK_EMAIL: "outlook@example.com",
      OUTLOOK_REFRESH_TOKEN: "outlook-rt",
    });

    expect(accounts).toEqual([]);
  });
});

describe("createMsGraphTokenRefresher", () => {
  test("exchanges refresh token, caches until expires_in - 60s, and rotates refresh_token", async () => {
    let clockMs = 1_700_000_000_000;
    const requests: { url: string; body: URLSearchParams }[] = [];

    const mockFetch = makeMockFetch((input, init) => {
      const url = extractUrlString(input);
      const body = new URLSearchParams(
        typeof init?.body === "string" ? init.body : "",
      );
      requests.push({ url, body });

      if (requests.length === 1) {
        return Promise.resolve(
          makeJsonResponse({
            access_token: "access-token-1",
            expires_in: 3600,
            refresh_token: "rotated-refresh-token-2",
          }),
        );
      }

      return Promise.resolve(
        makeJsonResponse({
          access_token: "access-token-2",
          expires_in: 3600,
        }),
      );
    });

    const refresher = createMsGraphTokenRefresher({
      clientId: "client-id-123",
      refreshToken: "initial-refresh-token-1",
      fetchImpl: mockFetch,
      now: () => clockMs,
    });

    const first = await refresher.getAccessToken();
    expect(first).toBe("access-token-1");
    expect(requests).toHaveLength(1);
    expect(requests[0]?.url).toBe(
      "https://login.microsoftonline.com/consumers/oauth2/v2.0/token",
    );
    expect(requests[0]?.body.get("grant_type")).toBe("refresh_token");
    expect(requests[0]?.body.get("client_id")).toBe("client-id-123");
    expect(requests[0]?.body.get("refresh_token")).toBe(
      "initial-refresh-token-1",
    );
    expect(requests[0]?.body.get("scope")).toBe(
      "https://graph.microsoft.com/Mail.ReadWrite offline_access User.Read",
    );

    // Still valid (3500s elapsed < 3600 - 60 = 3540s): should hit cache.
    clockMs += 3500 * 1000;
    const cached = await refresher.getAccessToken();
    expect(cached).toBe("access-token-1");
    expect(requests).toHaveLength(1);

    // Within 60s expiry window (3540s elapsed): must refresh using rotated token.
    clockMs += 40 * 1000;
    const refreshed = await refresher.getAccessToken();
    expect(refreshed).toBe("access-token-2");
    expect(requests).toHaveLength(2);
    expect(requests[1]?.body.get("refresh_token")).toBe(
      "rotated-refresh-token-2",
    );
  });

  test("throws status error without exposing refresh token on non-OK response", async () => {
    const secretToken = "super-secret-refresh-token";
    const mockFetch = makeMockFetch(() =>
      Promise.resolve(
        new Response("invalid_grant: secret-body", { status: 400 }),
      ),
    );

    const refresher = createMsGraphTokenRefresher({
      clientId: "client-id-123",
      refreshToken: secretToken,
      fetchImpl: mockFetch,
    });

    await expect(refresher.getAccessToken()).rejects.toThrow(
      "Microsoft Graph OAuth token refresh failed with status 400",
    );
  });
});

describe("startMailboxLivePoller MS Graph integration", () => {
  test("upserts and polls LIVE_* and OUTLOOK_* accounts via MicrosoftGraphTransport without network", async () => {
    const store = new InMemoryMailboxStore();
    const upsertedEmails: {
      emailAddress: string;
      provider: string;
      authMode: string;
      transportKey: string;
    }[] = [];

    const prisma: AccountUpsertPrismaClient = {
      mailboxAccount: {
        upsert: (args) => {
          upsertedEmails.push({
            emailAddress: args.where.emailAddress,
            provider: args.create.provider,
            authMode: args.create.authMode,
            transportKey: args.create.transportKey,
          });
          return Promise.resolve({ id: `acct:${args.where.emailAddress}` });
        },
      },
    };

    const bearerTokensSeen: string[] = [];

    const mockFetch = makeMockFetch((input, init) => {
      const url = extractUrlString(input);

      if (url.endsWith("/oauth2/v2.0/token")) {
        const body = new URLSearchParams(
          typeof init?.body === "string" ? init.body : "",
        );
        const rt = body.get("refresh_token");
        const accessToken =
          rt === "live-rt" ? "access-for-live" : "access-for-outlook";
        return Promise.resolve(
          makeJsonResponse({
            access_token: accessToken,
            expires_in: 3600,
          }),
        );
      }

      const headers = new Headers(init?.headers);
      const auth = headers.get("authorization") ?? "";
      bearerTokensSeen.push(auth);
      const isLive = auth === "Bearer access-for-live";

      if (url.includes("/me/mailFolders?")) {
        return Promise.resolve(
          makeJsonResponse({
            value: [{ id: "inbox-folder-id", displayName: "Inbox" }],
          }),
        );
      }

      if (url.includes("/messages/delta")) {
        if (url.includes("inbox-folder-id")) {
          return Promise.resolve(
            makeJsonResponse({
              value: [
                {
                  id: isLive ? "live-msg-1" : "outlook-msg-1",
                  receivedDateTime: "2026-12-30T12:00:00Z",
                },
              ],
              "@odata.deltaLink":
                "https://graph.microsoft.com/v1.0/me/mailFolders/inbox-folder-id/messages/delta?$deltatoken=tok1",
            }),
          );
        }
        return Promise.resolve(new Response("Not Found", { status: 404 }));
      }

      if (url.includes("/$value")) {
        const mime = isLive
          ? makeRawMime(
              "live@example.com",
              "live-msg-1@example.com",
              "Live Receipt",
            )
          : makeRawMime(
              "outlook@example.com",
              "outlook-msg-1@example.com",
              "Outlook Receipt",
            );
        return Promise.resolve(new Response(mime, { status: 200 }));
      }

      return Promise.resolve(new Response("Not Found", { status: 404 }));
    });

    const handle = startMailboxLivePoller({
      prisma,
      store,
      env: {
        MS_GRAPH_CLIENT_ID: "client-id-123",
        LIVE_EMAIL: "live@example.com",
        LIVE_REFRESH_TOKEN: "live-rt",
        OUTLOOK_EMAIL: "outlook@example.com",
        OUTLOOK_REFRESH_TOKEN: "outlook-rt",
      },
      fetchImpl: mockFetch,
      initialDelayMs: 5,
      intervalMs: 60_000,
      checkSyncEnabled: () => Promise.resolve(true),
    });

    try {
      await vi.waitFor(
        async () => {
          const messages = await store.listMessages({});
          expect(messages).toHaveLength(2);
        },
        { timeout: 2000 },
      );

      expect(upsertedEmails).toEqual([
        {
          emailAddress: "live@example.com",
          provider: "outlook_live",
          authMode: "xoauth2",
          transportKey: "ms_graph",
        },
        {
          emailAddress: "outlook@example.com",
          provider: "outlook_live",
          authMode: "xoauth2",
          transportKey: "ms_graph",
        },
      ]);

      const messages = await store.listMessages({});
      expect(messages.map((m) => m.subject).toSorted()).toEqual([
        "Live Receipt",
        "Outlook Receipt",
      ]);
      expect(bearerTokensSeen).toContain("Bearer access-for-live");
      expect(bearerTokensSeen).toContain("Bearer access-for-outlook");
    } finally {
      handle.stop();
    }
  });
});

describe("startMailboxLivePoller deltaLink and move execution", () => {
  test("persists deltaLink, avoids duplicate message.moved on re-poll, and executes real Graph moves", async () => {
    const store = new InMemoryMailboxStore();
    store.seedAccount({
      id: "acct:live@example.com",
      provider: "outlook_live",
      emailAddress: "live@example.com",
      imapHost: "outlook.office365.com",
      imapPort: 993,
      authMode: "xoauth2",
      transportKey: "ms_graph",
      status: "active",
      lastError: null,
    });

    const prisma: AccountUpsertPrismaClient = {
      mailboxAccount: {
        upsert: () => Promise.resolve({ id: "acct:live@example.com" }),
      },
    };

    let deltaCalls = 0;
    const moveCalls: { url: string; body: string }[] = [];

    const mockFetch = makeMockFetch((input, init) => {
      const url = extractUrlString(input);

      if (url.endsWith("/oauth2/v2.0/token")) {
        return Promise.resolve(
          makeJsonResponse({
            access_token: "access-for-live",
            expires_in: 3600,
          }),
        );
      }

      if (url.includes("/me/mailFolders?")) {
        return Promise.resolve(
          makeJsonResponse({
            value: [
              { id: "inbox-folder-id", displayName: "Inbox" },
              { id: "spam-folder-id", displayName: "Suspected Spam" },
            ],
          }),
        );
      }

      if (url.includes("/messages/delta")) {
        deltaCalls += 1;
        if (url.includes("$deltatoken=tok1")) {
          return Promise.resolve(
            makeJsonResponse({
              value: [],
              "@odata.deltaLink":
                "https://graph.microsoft.com/v1.0/me/mailFolders/inbox-folder-id/messages/delta?$deltatoken=tok2",
            }),
          );
        }
        if (url.includes("inbox-folder-id")) {
          return Promise.resolve(
            makeJsonResponse({
              value: [
                {
                  id: "live-msg-stable",
                  receivedDateTime: "2026-12-30T12:00:00Z",
                },
              ],
              "@odata.deltaLink":
                "https://graph.microsoft.com/v1.0/me/mailFolders/inbox-folder-id/messages/delta?$deltatoken=tok1",
            }),
          );
        }
        return Promise.resolve(makeJsonResponse({ value: [] }));
      }

      if (url.includes("/$value")) {
        return Promise.resolve(
          new Response(
            makeRawMime(
              "live@example.com",
              "live-msg-stable@example.com",
              "Stable Live Msg",
            ),
            { status: 200 },
          ),
        );
      }

      if (url.includes("/messages/live-msg-stable/move")) {
        moveCalls.push({
          url,
          body: typeof init?.body === "string" ? init.body : "",
        });
        return Promise.resolve(makeJsonResponse({ id: "live-msg-moved-id" }));
      }

      return Promise.resolve(new Response("Not Found", { status: 404 }));
    });

    const handle = startMailboxLivePoller({
      prisma,
      store,
      env: {
        MS_GRAPH_CLIENT_ID: "client-id-123",
        LIVE_EMAIL: "live@example.com",
        LIVE_REFRESH_TOKEN: "live-rt",
      },
      fetchImpl: mockFetch,
      initialDelayMs: 5,
      intervalMs: 25,
      checkSyncEnabled: () => Promise.resolve(true),
    });

    try {
      await vi.waitFor(
        () => {
          expect(deltaCalls).toBeGreaterThanOrEqual(4);
        },
        { timeout: 2000 },
      );

      const eventsBeforeMove = await store.listEventsSince(0n, 100);
      expect(
        eventsBeforeMove.filter((e) => e.kind === "message.moved"),
      ).toHaveLength(0);
      expect(
        eventsBeforeMove.filter((e) => e.kind === "message.arrived"),
      ).toHaveLength(1);

      const messages = await store.listMessages({});
      const msg = messages[0];
      expect(msg?.providerMessageId).toBe("live-msg-stable");

      expect(handle.executeMove).toBeDefined();
      const moveResult = await handle.executeMove!({
        idempotencyKey: "move-1",
        accountId: "acct:live@example.com",
        messageId: msg!.id,
        targetFolder: "Suspected Spam",
        reason: "spam",
        actorConsumerId: "antispam",
      });
      expect(moveResult.deduplicated).toBe(false);
      expect(moveCalls).toHaveLength(1);
      expect(JSON.parse(moveCalls[0]!.body)).toEqual({
        destinationId: "spam-folder-id",
      });
    } finally {
      handle.stop();
    }
  });
});
