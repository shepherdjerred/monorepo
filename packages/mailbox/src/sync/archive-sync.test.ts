import type { AccountConnectionConfig } from "@shepherdjerred/mailbox/transport/types.ts";
import { ImapIdleTransport } from "@shepherdjerred/mailbox/transport/imap-idle.ts";
import { describe, expect, test } from "vitest";
import { ARCHIVE_LIMITS, ArchiveSync } from "./archive-sync.ts";
import { FakeImapServer } from "./fake-imap-server.ts";
import {
  InMemoryRawEmailObjectStore,
  InProcessEventHub,
} from "./store-types.ts";
import { InMemoryMailboxStore } from "./store.ts";
import { MailboxSyncEngine } from "./sync-engine.ts";

const ALL_MAIL = "[Gmail]/All Mail";
const ACCOUNT: AccountConnectionConfig = {
  accountId: "acct-1",
  provider: "gmail",
  emailAddress: "person@example.com",
  imapHost: "imap.example.com",
  imapPort: 993,
  authMode: "app_password",
  transportKey: "imap_idle",
  credentials: {
    authMode: "app_password",
    username: "person@example.com",
    password: "synthetic",
  },
  watchedFolders: [{ folderPath: "INBOX", watchMode: "idle" }],
};

function email(id: string, from = "receipts@costco.com"): string {
  return [
    `From: ${from}`,
    `Message-ID: <${id}@example.com>`,
    "Subject: Your receipt",
    "Date: Sat, 26 Dec 2026 12:00:00 +0000",
    "",
    "Total: $10.00",
  ].join("\r\n");
}

function setup() {
  const server = new FakeImapServer();
  server.addFolder("INBOX");
  server.addFolder("[Gmail]", String.raw`\Noselect`);
  server.addFolder(ALL_MAIL, String.raw`\All`);
  const store = new InMemoryMailboxStore();
  const eventHub = new InProcessEventHub();
  let now = Date.parse("2026-12-30T00:00:00Z");
  /** A new instance keeps no memory, like a restarted process. */
  const startArchive = () =>
    new ArchiveSync({
      store,
      eventHub,
      connect: server.connect,
      now: () => new Date(now),
    });
  const engine = new MailboxSyncEngine({
    store,
    objectStore: new InMemoryRawEmailObjectStore(),
    eventHub,
  });
  const transport = new ImapIdleTransport({ connect: server.connect });
  return {
    server,
    store,
    startArchive,
    syncInbox: () => engine.syncFolder(ACCOUNT, transport, "INBOX"),
    advance: (ms: number) => {
      now += ms;
    },
  };
}

describe("ArchiveSync", () => {
  test("keeps a message seen in INBOX and All Mail as one, without moves", async () => {
    const { server, store, startArchive, syncInbox, advance } = setup();
    server.deliver("INBOX", 1, email("both"));
    server.deliver(ALL_MAIL, 11, email("both"));
    server.deliver(ALL_MAIL, 12, email("archived"));
    const archive = startArchive();

    for (let cycle = 0; cycle < 4; cycle += 1) {
      await syncInbox();
      await archive.runIfDue(ACCOUNT);
      advance(ARCHIVE_LIMITS.caughtUpIntervalMs);
    }

    const events = await store.listEventsSince(0n);
    expect(events.map((e) => [e.kind, e.toFolderPath])).toEqual([
      ["message.arrived", "INBOX"],
      ["message.arrived", ALL_MAIL],
    ]);
    const archived = await store.getMessage(events[1]?.messageId ?? "");
    expect(archived?.rawBody).toBe("Total: $10.00");
  });

  test("settles in INBOX when the archive pass saw the message first", async () => {
    const { server, store, startArchive, syncInbox, advance } = setup();
    server.deliver("INBOX", 1, email("race"));
    server.deliver(ALL_MAIL, 11, email("race"));
    const archive = startArchive();

    for (let cycle = 0; cycle < 4; cycle += 1) {
      await archive.runIfDue(ACCOUNT);
      await syncInbox();
      advance(ARCHIVE_LIMITS.caughtUpIntervalMs);
    }

    const events = await store.listEventsSince(0n);
    expect(events.map((e) => [e.kind, e.toFolderPath])).toEqual([
      ["message.arrived", ALL_MAIL],
      ["message.moved", "INBOX"],
    ]);
  });

  test("bounds each pass and resumes after a restart", async () => {
    const { server, store, startArchive, advance } = setup();
    const total = ARCHIVE_LIMITS.messagesPerPass + 3;
    for (let uid = 1; uid <= total; uid += 1) {
      server.deliver(ALL_MAIL, uid, email(`m${String(uid)}`));
    }

    expect(await startArchive().runIfDue(ACCOUNT)).toMatchObject({
      storedCount: ARCHIVE_LIMITS.messagesPerPass,
      hasMore: true,
    });
    server.commands.length = 0;
    const restarted = startArchive();
    expect(await restarted.runIfDue(ACCOUNT)).toMatchObject({
      storedCount: 3,
      knownCount: 0,
      hasMore: false,
    });
    expect(server.commands.find((c) => c.startsWith("UID SEARCH"))).toContain(
      `UID ${String(ARCHIVE_LIMITS.messagesPerPass + 1)}:${String(total)} SINCE 3-Jul-2026 `,
    );
    expect(await store.listEventsSince(0n)).toHaveLength(total);

    // Caught up: no connection until due, then no search without new mail.
    server.commands.length = 0;
    expect(await restarted.runIfDue(ACCOUNT)).toBeUndefined();
    expect(server.commands).toEqual([]);
    advance(ARCHIVE_LIMITS.caughtUpIntervalMs);
    await restarted.runIfDue(ACCOUNT);
    expect(server.commands.some((c) => c.startsWith("UID"))).toBe(false);
  });

  test("starts over without duplicates when UIDVALIDITY changes", async () => {
    const { server, store, startArchive } = setup();
    server.deliver(ALL_MAIL, 5, email("one"));
    await startArchive().runIfDue(ACCOUNT);
    server.folder(ALL_MAIL).uidValidity = 8;
    expect(await startArchive().runIfDue(ACCOUNT)).toMatchObject({
      storedCount: 0,
      knownCount: 1,
    });
    expect(await store.listEventsSince(0n)).toHaveLength(1);
  });

  test("records a message's new UID when its folder is renumbered", async () => {
    const { server, store, startArchive } = setup();
    server.deliver(ALL_MAIL, 5, email("one"));
    await startArchive().runIfDue(ACCOUNT);
    server.folder(ALL_MAIL).uidValidity = 8;
    server.folder(ALL_MAIL).messages.clear();
    server.deliver(ALL_MAIL, 1, email("one"));
    await startArchive().runIfDue(ACCOUNT);
    expect(await store.listMessages({})).toMatchObject([{ currentUid: 1 }]);
  });

  test.each([true, false])(
    "finds mail that arrives during a search next time (UIDNEXT: %s)",
    async (reportsUidNext) => {
      const { server, store, startArchive } = setup();
      server.reportsUidNext = reportsUidNext;
      server.deliver(ALL_MAIL, 1, email("one"));
      server.afterSearch = () => {
        // The first sender search is over, but later ones could see UID 3.
        server.deliver(ALL_MAIL, 2, email("two"));
        server.deliver(ALL_MAIL, 3, email("three", "alerts@schwab.com"));
      };
      await startArchive().runIfDue(ACCOUNT);
      expect(await store.listMessages({})).toHaveLength(1);
      await startArchive().runIfDue(ACCOUNT);
      expect(await store.listMessages({})).toHaveLength(3);
    },
  );

  test("reads the text that follows a large attachment", async () => {
    const { server, store, startArchive } = setup();
    server.deliver(
      ALL_MAIL,
      1,
      [
        "From: receipts@costco.com",
        "Message-ID: <large@example.com>",
        "Subject: Your receipt",
        'Content-Type: multipart/mixed; boundary="b"',
        "",
        "--b",
        "Content-Type: application/pdf",
        "Content-Transfer-Encoding: base64",
        "",
        "A".repeat(ARCHIVE_LIMITS.maxBytesPerMessage),
        "--b",
        "Content-Type: text/plain",
        "",
        "Total: $10.00",
        "--b--",
      ].join("\r\n"),
    );
    await startArchive().runIfDue(ACCOUNT);
    const [message] = await store.listMessages({});
    const stored = await store.getMessage(message?.id ?? "");
    expect(stored?.rawBody).toBe("Total: $10.00");
    expect(stored?.excerptText).toBe("Total: $10.00");
  });

  test("sends only commands that cannot change the mailbox", async () => {
    const { server, startArchive } = setup();
    server.deliver(ALL_MAIL, 1, email("one"));
    await startArchive().runIfDue(ACCOUNT);

    const verbs = server.commands.map(
      (command) => /^(?:UID )?[A-Z]+/u.exec(command)?.[0],
    );
    expect(new Set(verbs)).toEqual(
      new Set([
        "CAPABILITY",
        "LOGIN",
        "LIST",
        "EXAMINE",
        "UID SEARCH",
        "UID FETCH",
        "LOGOUT",
      ]),
    );
    const fetches = server.commands.filter((c) => c.startsWith("UID FETCH"));
    expect(fetches).toEqual([
      "UID FETCH 1 (UID INTERNALDATE BODY.PEEK[]<0.1048576>)",
    ]);
    expect(server.commands.every((command) => command.length < 1000)).toBe(
      true,
    );
  });

  test("does not store mail that only looks like a finance sender", async () => {
    const { server, store, startArchive } = setup();
    server.deliver(ALL_MAIL, 1, email("a", '"chase.com" <x@example.com>'));
    server.deliver(ALL_MAIL, 2, email("b", "x@chase.com.example.com"));
    server.deliver(ALL_MAIL, 3, email("c", "friend@example.com"));
    expect(await startArchive().runIfDue(ACCOUNT)).toMatchObject({
      storedCount: 0,
      rejectedCount: 2,
    });
    expect(await store.listMessages({})).toEqual([]);
  });

  test("without an All folder, searches every folder that holds received mail", async () => {
    const { server, store, startArchive } = setup();
    server.folders.delete(ALL_MAIL);
    server.addFolder("Archive", String.raw`\Archive`);
    server.addFolder("Receipts");
    server.addFolder("Bin", String.raw`\Trash`);
    server.addFolder("Spam");
    server.deliver("Archive", 1, email("a"));
    server.deliver("Receipts", 1, email("b"));
    server.deliver("Bin", 1, email("c"));
    server.deliver("Spam", 1, email("d"));
    await startArchive().runIfDue(ACCOUNT);
    const stored = await store.listMessages({});
    expect(stored.map((m) => m.folderPath).toSorted()).toEqual([
      "Archive",
      "Receipts",
    ]);
  });
});
