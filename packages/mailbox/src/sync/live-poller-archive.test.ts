import { expect, test, vi } from "vitest";
import { ImapIdleTransport } from "@shepherdjerred/mailbox/transport/imap-idle.ts";
import { FakeImapServer } from "./fake-imap-server.ts";
import { startMailboxLivePoller } from "./live-poller.ts";
import { InMemoryMailboxStore } from "./store.ts";

function start(enabled: boolean) {
  const server = new FakeImapServer();
  server.addFolder("INBOX");
  server.addFolder("Archive");
  const checkSyncEnabled = vi.fn(() => Promise.resolve(enabled));
  const poller = startMailboxLivePoller({
    prisma: {
      mailboxAccount: { upsert: () => Promise.resolve({ id: "acct-1" }) },
    },
    store: new InMemoryMailboxStore(),
    env: {
      FASTMAIL_EMAIL: "person@example.com",
      FASTMAIL_APP_PASSWORD: "synthetic",
    },
    transport: new ImapIdleTransport({ connect: server.connect }),
    archiveConnect: server.connect,
    initialDelayMs: 0,
    intervalMs: 1,
    checkSyncEnabled,
  });
  return { server, checkSyncEnabled, poller };
}

test("reads INBOX and then the archive while sync is enabled", async () => {
  const { server, poller } = start(true);
  await vi.waitFor(() => {
    expect(server.commands).toContain('EXAMINE "Archive"');
  });
  poller.stop();
  expect(server.commands.indexOf('SELECT "INBOX"')).toBeLessThan(
    server.commands.indexOf('EXAMINE "Archive"'),
  );
});

test("opens no connection while mailbox-sync-enabled is off", async () => {
  const { server, checkSyncEnabled, poller } = start(false);
  await vi.waitFor(() => {
    expect(checkSyncEnabled.mock.calls.length).toBeGreaterThan(2);
  });
  poller.stop();
  expect(server.commands).toEqual([]);
});
