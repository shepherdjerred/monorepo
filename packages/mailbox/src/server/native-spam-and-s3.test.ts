import { describe, expect, it } from "vitest";
import { InMemoryConsumerTokenStore } from "@shepherdjerred/mailbox/auth/scopes.ts";
import { createHandler } from "@shepherdjerred/mailbox/server.ts";
import { MicrosoftGraphTransport } from "@shepherdjerred/mailbox/transport/ms-graph.ts";
import { getNativeSpamFolder } from "@shepherdjerred/mailbox/transport/presets.ts";
import type { AccountConnectionConfig } from "@shepherdjerred/mailbox/transport/types.ts";
import {
  createRawEmailObjectStoreFromEnv,
  S3RawEmailObjectStore,
  type S3FetchLike,
} from "@shepherdjerred/mailbox/sync/s3-object-store.ts";
import { InMemoryRawEmailObjectStore } from "@shepherdjerred/mailbox/sync/store-types.ts";
import { InMemoryMailboxStore } from "@shepherdjerred/mailbox/sync/store.ts";

const GRAPH_ACCOUNT: AccountConnectionConfig = {
  accountId: "acc-outlook",
  provider: "outlook_live",
  emailAddress: "user@example.com",
  imapHost: "outlook.office365.com",
  imapPort: 993,
  authMode: "xoauth2",
  transportKey: "ms_graph",
  credentials: {
    authMode: "xoauth2",
    username: "user@example.com",
    accessToken: "test-token",
  },
  watchedFolders: [{ folderPath: "INBOX", watchMode: "idle" }],
};

function inputUrl(input: string | URL | Request): string {
  if (typeof input === "string") return input;
  return input instanceof URL ? input.href : input.url;
}

function asFetch(fn: S3FetchLike): typeof fetch {
  return Object.assign(fn, {
    preconnect: () => {
      // noop for test double
    },
  });
}

describe("getNativeSpamFolder", () => {
  it("maps each provider to its native spam folder", () => {
    expect(getNativeSpamFolder("fastmail")).toBe("Spam");
    expect(getNativeSpamFolder("gmail")).toBe("[Gmail]/Spam");
    expect(getNativeSpamFolder("outlook_live")).toBe("Junk Email");
    expect(getNativeSpamFolder("outlook_m365")).toBe("Junk Email");
  });
});

describe("MicrosoftGraphTransport.markAsSpam", () => {
  it("calls markAsJunk when supported", async () => {
    const calls: {
      url: string;
      method: string | undefined;
      body: string | undefined;
    }[] = [];
    const fetchImpl = asFetch((input, init) => {
      const url = inputUrl(input);
      calls.push({
        url,
        method: init?.method,
        body: typeof init?.body === "string" ? init.body : undefined,
      });
      return Promise.resolve(Response.json({ id: "msg-junk-1" }));
    });

    const transport = new MicrosoftGraphTransport({ fetchImpl });
    const result = await transport.markAsSpam(GRAPH_ACCOUNT, {
      accountId: GRAPH_ACCOUNT.accountId,
      sourceFolder: "INBOX",
      currentUid: 42,
      providerMessageId: "msg-1",
    });

    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toContain("/me/messages/msg-1/markAsJunk");
    expect(calls[0]?.body).toBe(JSON.stringify({ moveToJunk: true }));
    expect(result.targetFolder).toBe("Junk Email");
    expect(result.providerMessageId).toBe("msg-junk-1");
  });

  it("falls back to move to junkemail when markAsJunk returns 404", async () => {
    const urls: string[] = [];
    const fetchImpl = asFetch((input) => {
      const url = inputUrl(input);
      urls.push(url);
      if (url.endsWith("/markAsJunk")) {
        return Promise.resolve(new Response("Not Found", { status: 404 }));
      }
      if (url.includes("/me/mailFolders")) {
        return Promise.resolve(Response.json({ value: [] }));
      }
      return Promise.resolve(Response.json({ id: "msg-moved-1" }));
    });

    const transport = new MicrosoftGraphTransport({ fetchImpl });
    const result = await transport.markAsSpam(GRAPH_ACCOUNT, {
      accountId: GRAPH_ACCOUNT.accountId,
      sourceFolder: "INBOX",
      currentUid: 42,
      providerMessageId: "msg-1",
    });

    expect(urls.some((u) => u.endsWith("/markAsJunk"))).toBe(true);
    expect(urls.some((u) => u.endsWith("/move"))).toBe(true);
    expect(result.targetFolder).toBe("Junk Email");
    expect(result.providerMessageId).toBe("msg-moved-1");
  });
});

describe("S3RawEmailObjectStore", () => {
  it("uploads and retrieves raw RFC 5322 bytes and returns undefined on 404", async () => {
    const objects = new Map<string, Uint8Array>();
    const fetchImpl: S3FetchLike = (input, init) => {
      const url = inputUrl(input);
      const method = init?.method ?? "GET";
      if (method === "PUT") {
        const body = init?.body;
        if (body instanceof Uint8Array) {
          objects.set(url, new Uint8Array(body));
        }
        return Promise.resolve(new Response(null, { status: 200 }));
      }
      const existing = objects.get(url);
      if (existing === undefined) {
        return Promise.resolve(new Response("Not Found", { status: 404 }));
      }
      return Promise.resolve(new Response(existing, { status: 200 }));
    };

    const store = new S3RawEmailObjectStore({
      endpoint: "http://seaweedfs:8333",
      bucket: "mailbox-raw",
      accessKeyId: "ak",
      secretAccessKey: "sk",
      region: "us-east-1",
      fetchImpl,
    });

    const sample = new TextEncoder().encode("From: a@example.com\r\n\r\nHi");
    await store.putRawEmail("mailbox/acc/hash.eml", sample);
    const fetched = await store.getRawEmail("mailbox/acc/hash.eml");
    expect(new TextDecoder().decode(fetched)).toBe(
      "From: a@example.com\r\n\r\nHi",
    );
    expect(await store.getRawEmail("mailbox/acc/missing.eml")).toBeUndefined();
  });

  it("falls back to NOOP store when env vars are absent", async () => {
    const store = createRawEmailObjectStoreFromEnv({});
    await store.putRawEmail("k", new Uint8Array([1, 2, 3]));
    expect(await store.getRawEmail("k")).toBeUndefined();
  });
});

describe("GET /v1/messages/:id/raw", () => {
  it("returns 401 without token and 200 message/rfc822 with valid token", async () => {
    const store = new InMemoryMailboxStore();
    store.seedAccount({
      id: "acc-fastmail",
      provider: "fastmail",
      emailAddress: "user@example.com",
      imapHost: "imap.fastmail.com",
      imapPort: 993,
      authMode: "app_password",
      transportKey: "imap_idle",
      status: "connected",
      lastError: null,
    });
    const folder = await store.getOrCreateFolder(
      "acc-fastmail",
      "INBOX",
      "idle",
    );
    const inserted = await store.insertMessageWithEvent({
      accountId: "acc-fastmail",
      folderId: folder.id,
      folderPath: "INBOX",
      currentUid: 1,
      s3RawKey: "mailbox/acc/abc.eml",
      rawBody: null,
      parsed: {
        stableKey: "rfc:test-1",
        rfcMessageId: "<test-1@example.com>",
        gmailMessageId: null,
        subject: "Test",
        fromAddress: "sender@example.com",
        toAddresses: ["user@example.com"],
        receivedAt: new Date("2026-01-01T00:00:00Z"),
        excerptText: "Hello",
        replyTo: null,
        returnPath: null,
        deliveredTo: null,
        inReplyTo: null,
        referencesHeader: null,
        authenticationResults: null,
        listUnsubscribe: null,
        listId: null,
        xSpamHeaders: {},
        contentSha256: "abc",
        bodyText: "Hello",
      },
    });

    const objectStore = new InMemoryRawEmailObjectStore();
    const rawEml = new TextEncoder().encode(
      "From: sender@example.com\r\nSubject: Test\r\n\r\nHello",
    );
    await objectStore.putRawEmail("mailbox/acc/abc.eml", rawEml);

    const tokenStore = new InMemoryConsumerTokenStore();
    tokenStore.registerPlaintextToken({
      consumerId: "antispam",
      rawToken: "tok-1",
      scope: "read_move_only",
    });

    const server = createHandler({ store, objectStore, tokenStore });

    const unauth = await server.handle(
      new Request(`http://localhost/v1/messages/${inserted.message.id}/raw`),
    );
    expect(unauth.status).toBe(401);

    const ok = await server.handle(
      new Request(`http://localhost/v1/messages/${inserted.message.id}/raw`, {
        headers: { authorization: "Bearer tok-1" },
      }),
    );
    expect(ok.status).toBe(200);
    expect(ok.headers.get("content-type")).toBe("message/rfc822");
    expect(await ok.text()).toContain("From: sender@example.com");
  });
});
