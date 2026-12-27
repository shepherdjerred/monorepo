import { describe, expect, test } from "vitest";
import type {
  AccountConnectionConfig,
  FetchDeltaResult,
  FolderSyncCursor,
  MailboxTransport,
  RawTransportMessage,
} from "@shepherdjerred/mailbox/transport/types.ts";
import {
  InMemoryRawEmailObjectStore,
  InProcessEventHub,
  type MailboxEventRecord,
} from "./store-types.ts";
import { InMemoryMailboxStore } from "./store.ts";
import { MailboxSyncEngine } from "./sync-engine.ts";

function makeAccount(id = "acct-fastmail"): AccountConnectionConfig {
  return {
    accountId: id,
    provider: "fastmail",
    emailAddress: "root@sjer.red",
    imapHost: "imap.fastmail.com",
    imapPort: 993,
    authMode: "app_password",
    transportKey: "imap_idle",
    credentials: {
      authMode: "app_password",
      username: "root@sjer.red",
      password: "secret",
    },
    watchedFolders: [
      { folderPath: "INBOX", watchMode: "idle" },
      { folderPath: "Suspected Spam", watchMode: "headers_only" },
    ],
  };
}

function makeRawEmail(messageId: string, subject: string): Uint8Array {
  const raw = [
    "From: sender@example.com",
    "To: root@sjer.red",
    `Message-ID: <${messageId}>`,
    `Subject: ${subject}`,
    "Date: Sat, 26 Dec 2026 15:00:00 +0000",
    "",
    `Body for ${subject}`,
  ].join("\r\n");
  return new TextEncoder().encode(raw);
}

function makeStubTransport(
  deltasByFolder: Map<string, readonly RawTransportMessage[]>,
): {
  readonly transport: MailboxTransport;
  readonly moveCalls: {
    sourceFolder: string;
    targetFolder: string;
    currentUid: number;
  }[];
} {
  const moveCalls: {
    sourceFolder: string;
    targetFolder: string;
    currentUid: number;
  }[] = [];

  const transport: MailboxTransport = {
    transportKey: "imap_idle",
    listFolders: () => Promise.resolve([]),
    fetchDelta: (
      _account,
      cursor: FolderSyncCursor,
    ): Promise<FetchDeltaResult> => {
      const messages = deltasByFolder.get(cursor.folderPath) ?? [];
      const maxUid = messages.reduce(
        (max, m) => Math.max(max, m.uid),
        cursor.lastSeenUid,
      );
      return Promise.resolve({
        uidValidityReset: false,
        messages,
        cursor: {
          folderPath: cursor.folderPath,
          uidValidity: cursor.uidValidity ?? 1001n,
          highestModSeq: 50n,
          lastSeenUid: maxUid,
        },
      });
    },
    startIdle: () =>
      Promise.resolve({
        getMode: () => "idle" as const,
        stop: () => Promise.resolve(),
      }),
    ensureFolder: () => Promise.resolve(),
    moveMessage: (_account, request) => {
      moveCalls.push({
        sourceFolder: request.sourceFolder,
        targetFolder: request.targetFolder,
        currentUid: request.currentUid,
      });
      return Promise.resolve({
        previousFolder: request.sourceFolder,
        targetFolder: request.targetFolder,
        newUid: 900,
      });
    },
  };

  return { transport, moveCalls };
}

describe("MailboxSyncEngine", () => {
  test("tracks per-folder cursors, deduplicates cross-folder moves without duplicate S3 upload, and emits monotonic eventSeq", async () => {
    const store = new InMemoryMailboxStore();
    const objectStore = new InMemoryRawEmailObjectStore();
    const pushedEvents: MailboxEventRecord[] = [];
    const notifiedSeqs: bigint[] = [];
    const eventHub = new InProcessEventHub({
      onNotify: (event) => {
        notifiedSeqs.push(event.eventSeq);
        return Promise.resolve();
      },
    });
    eventHub.subscribe((event) => {
      pushedEvents.push(event);
    });

    const engine = new MailboxSyncEngine({ store, objectStore, eventHub });
    const account = makeAccount();
    const emlBytes = makeRawEmail("invoice-1@vendor.com", "Invoice #1");

    const deltas = new Map<string, readonly RawTransportMessage[]>([
      [
        "INBOX",
        [
          {
            uid: 10,
            folderPath: "INBOX",
            rawBytes: emlBytes,
          },
        ],
      ],
      [
        "Suspected Spam",
        [
          {
            uid: 42,
            folderPath: "Suspected Spam",
            rawBytes: emlBytes,
          },
        ],
      ],
    ]);

    const { transport } = makeStubTransport(deltas);

    const inboxSummary = await engine.syncFolder(account, transport, "INBOX");
    expect(inboxSummary.arrivedCount).toBe(1);
    expect(inboxSummary.movedCount).toBe(0);
    expect(objectStore.putCount).toBe(1);

    // Same stableKey later appears in Suspected Spam -> cross-move dedup!
    const spamSummary = await engine.syncFolder(
      account,
      transport,
      "Suspected Spam",
      "headers_only",
    );
    expect(spamSummary.arrivedCount).toBe(0);
    expect(spamSummary.movedCount).toBe(1);
    expect(objectStore.putCount).toBe(1);

    const folders = await store.listFolders(account.accountId);
    expect(folders).toHaveLength(2);
    expect(folders.find((f) => f.folderPath === "INBOX")?.lastSeenUid).toBe(10);
    expect(
      folders.find((f) => f.folderPath === "Suspected Spam")?.lastSeenUid,
    ).toBe(42);

    const messages = await store.listMessages({ accountId: account.accountId });
    expect(messages).toHaveLength(1);
    expect(messages[0]?.folderPath).toBe("Suspected Spam");
    expect(messages[0]?.currentUid).toBe(42);

    expect(
      pushedEvents.map((e) => [
        e.eventSeq,
        e.kind,
        e.fromFolderPath,
        e.toFolderPath,
      ]),
    ).toEqual([
      [1n, "message.arrived", null, "INBOX"],
      [2n, "message.moved", "INBOX", "Suspected Spam"],
    ]);
    expect(notifiedSeqs).toEqual([1n, 2n]);

    const catchUp = await store.listEventsSince(1n);
    expect(catchUp).toHaveLength(1);
    expect(catchUp[0]?.eventSeq).toBe(2n);
    expect(catchUp[0]?.kind).toBe("message.moved");
  });

  test("moveMessageWithAudit is idempotent and records undoAction", async () => {
    const store = new InMemoryMailboxStore();
    const objectStore = new InMemoryRawEmailObjectStore();
    const eventHub = new InProcessEventHub();
    const engine = new MailboxSyncEngine({ store, objectStore, eventHub });
    const account = makeAccount();

    const deltas = new Map<string, readonly RawTransportMessage[]>([
      [
        "INBOX",
        [
          {
            uid: 55,
            folderPath: "INBOX",
            rawBytes: makeRawEmail("promo-1@spam.example", "Win a prize"),
          },
        ],
      ],
    ]);
    const { transport, moveCalls } = makeStubTransport(deltas);
    await engine.syncFolder(account, transport, "INBOX");

    const [message] = await store.listMessages({
      accountId: account.accountId,
    });
    expect(message).toBeDefined();
    if (message === undefined) {
      throw new Error("expected synced message");
    }

    const first = await engine.moveMessageWithAudit(transport, {
      idempotencyKey: "spam-rule-1",
      account,
      messageId: message.id,
      targetFolder: "Suspected Spam",
      reason: "spam score 9.4",
      actorConsumerId: "antispam",
    });
    expect(first.deduplicated).toBe(false);
    expect(first.actionLog.previousFolder).toBe("INBOX");
    expect(first.actionLog.targetFolder).toBe("Suspected Spam");
    expect(first.actionLog.undoAction).toEqual({
      type: "move",
      accountId: account.accountId,
      messageId: message.id,
      targetFolder: "INBOX",
    });
    expect(moveCalls).toHaveLength(1);

    // Repeating the same idempotencyKey must NOT invoke transport again.
    const second = await engine.moveMessageWithAudit(transport, {
      idempotencyKey: "spam-rule-1",
      account,
      messageId: message.id,
      targetFolder: "Suspected Spam",
      reason: "spam score 9.4",
      actorConsumerId: "antispam",
    });
    expect(second.deduplicated).toBe(true);
    expect(second.actionLog.id).toBe(first.actionLog.id);
    expect(moveCalls).toHaveLength(1);
  });
});
