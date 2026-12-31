import { describe, expect, test, vi } from "vitest";
import {
  buildXoauth2SaslPayload,
  GmailFolderGuardError,
  ImapIdleDroppedError,
  ImapIdleTransport,
  ImapMoveUnsupportedError,
  type ImapFetchParams,
  type ImapSessionDriver,
  type SelectedMailboxState,
} from "./imap-idle.ts";
import { MS_GRAPH_REQUIRED_SCOPES } from "./ms-graph-auth.ts";
import { MicrosoftGraphTransport } from "./ms-graph.ts";
import {
  getProviderPresetByEmail,
  MAILBOX_ACCOUNT_PRESETS,
} from "./presets.ts";
import type { AccountConnectionConfig } from "./types.ts";

function makeAccount(
  provider: AccountConnectionConfig["provider"],
  emailAddress: string,
): AccountConnectionConfig {
  return {
    accountId: `acct-${provider}`,
    provider,
    emailAddress,
    imapHost: "imap.example.com",
    imapPort: 993,
    authMode: provider === "fastmail" ? "app_password" : "xoauth2",
    transportKey: "imap_idle",
    credentials:
      provider === "fastmail"
        ? { authMode: "app_password", username: emailAddress, password: "pw" }
        : {
            authMode: "xoauth2",
            username: emailAddress,
            accessToken: "tok-123",
          },
    watchedFolders: [{ folderPath: "INBOX", watchMode: "idle" }],
  };
}

function makeFakeSession(
  overrides: Partial<ImapSessionDriver> = {},
): ImapSessionDriver {
  const defaultSelected: SelectedMailboxState = {
    uidValidity: 100n,
    highestModSeq: 500n,
    exists: 1,
    supportsCondstore: true,
    supportsMove: true,
  };
  return {
    listMailboxes: () =>
      Promise.resolve([
        { path: "INBOX", delimiter: "/" },
        { path: "[Gmail]/All Mail", delimiter: "/" },
      ]),
    selectMailbox: () => Promise.resolve(defaultSelected),
    fetchSince: () => Promise.resolve([]),
    idle: (_folder, _onNotification, signal) =>
      new Promise<void>((resolve) => {
        signal.addEventListener("abort", () => {
          resolve();
        });
      }),
    createMailbox: () => Promise.resolve(),
    moveUid: () => Promise.resolve({ newUid: 777 }),
    disconnect: () => Promise.resolve(),
    ...overrides,
  };
}

describe("ImapIdleTransport", () => {
  test("rejects [Gmail]/All Mail for Gmail accounts and filters it from listFolders", async () => {
    const gmail = makeAccount("gmail", "shepherdjerred@gmail.com");
    const transport = new ImapIdleTransport({
      connect: () => Promise.resolve(makeFakeSession()),
    });

    const folders = await transport.listFolders(gmail);
    expect(folders.map((f) => f.path)).toEqual(["INBOX"]);

    await expect(
      transport.fetchDelta(gmail, {
        folderPath: "[Gmail]/All Mail",
        uidValidity: null,
        highestModSeq: null,
        lastSeenUid: 0,
      }),
    ).rejects.toBeInstanceOf(GmailFolderGuardError);

    await expect(
      transport.startIdle(gmail, "[Gmail]/All Mail", vi.fn()),
    ).rejects.toBeInstanceOf(GmailFolderGuardError);
  });

  test("resets cursor on UIDVALIDITY rollover and uses CONDSTORE when valid", async () => {
    const fastmail = makeAccount("fastmail", "root@sjer.red");
    const capturedParams: ImapFetchParams[] = [];

    const transport = new ImapIdleTransport({
      connect: () =>
        Promise.resolve(
          makeFakeSession({
            selectMailbox: () =>
              Promise.resolve({
                uidValidity: 202n,
                highestModSeq: 800n,
                exists: 2,
                supportsCondstore: true,
                supportsMove: true,
              }),
            fetchSince: (params) => {
              capturedParams.push(params);
              return Promise.resolve([
                {
                  uid: 3,
                  modSeq: 805n,
                  folderPath: "INBOX",
                  rawBytes: new TextEncoder().encode("Subject: Hi\r\n\r\nBody"),
                },
              ]);
            },
          }),
        ),
    });

    // Previous cursor had uidValidity 101n -> rollover to 202n must reset sinceUid=0 & sinceModSeq=null
    const rollover = await transport.fetchDelta(fastmail, {
      folderPath: "INBOX",
      uidValidity: 101n,
      highestModSeq: 700n,
      lastSeenUid: 99,
    });
    expect(rollover.uidValidityReset).toBe(true);
    expect(capturedParams[0]).toEqual({
      folderPath: "INBOX",
      sinceUid: 0,
      sinceModSeq: null,
    });
    expect(rollover.cursor).toEqual({
      folderPath: "INBOX",
      uidValidity: 202n,
      highestModSeq: 805n,
      lastSeenUid: 3,
    });

    // Subsequent fetch with matching uidValidity passes CONDSTORE highestModSeq
    const incremental = await transport.fetchDelta(fastmail, rollover.cursor);
    expect(incremental.uidValidityReset).toBe(false);
    expect(capturedParams[1]).toEqual({
      folderPath: "INBOX",
      sinceUid: 3,
      sinceModSeq: 805n,
    });
  });

  test("falls back automatically to short-polling when Outlook/Live drops IDLE", async () => {
    const outlook = makeAccount("outlook_live", "jsheph032010@live.com");
    const events: string[] = [];

    const transport = new ImapIdleTransport({
      shortPollIntervalMs: 15,
      connect: () =>
        Promise.resolve(
          makeFakeSession({
            idle: () =>
              Promise.reject(new ImapIdleDroppedError("BYE Connection closed")),
          }),
        ),
    });

    const pollSeen = Promise.withResolvers<undefined>();
    const handle = await transport.startIdle(outlook, "INBOX", (event) => {
      events.push(event.reason);
      if (event.reason === "poll") {
        pollSeen.resolve(undefined);
      }
    });

    await pollSeen.promise;
    expect(handle.getMode()).toBe("short_poll");
    expect(events).toContain("poll");
    await handle.stop();
  });

  test("enforces RFC 6851 move-only contract and omits delete/expunge", async () => {
    const fastmail = makeAccount("fastmail", "root@sjer.red");
    const created: string[] = [];
    const moved: [string, number, string][] = [];

    const transport = new ImapIdleTransport({
      connect: () =>
        Promise.resolve(
          makeFakeSession({
            listMailboxes: () =>
              Promise.resolve([{ path: "INBOX", delimiter: "/" }]),
            createMailbox: (folder) => {
              created.push(folder);
              return Promise.resolve();
            },
            moveUid: (src, uid, dst) => {
              moved.push([src, uid, dst]);
              return Promise.resolve({ newUid: 321 });
            },
          }),
        ),
    });

    expect("deleteMessage" in transport).toBe(false);
    expect("expunge" in transport).toBe(false);

    const result = await transport.moveMessage(fastmail, {
      accountId: fastmail.accountId,
      sourceFolder: "INBOX",
      targetFolder: "Suspected Spam",
      currentUid: 44,
    });
    expect(created).toEqual(["Suspected Spam"]);
    expect(moved).toEqual([["INBOX", 44, "Suspected Spam"]]);
    expect(result).toEqual({
      previousFolder: "INBOX",
      targetFolder: "Suspected Spam",
      newUid: 321,
    });

    const noMoveTransport = new ImapIdleTransport({
      connect: () =>
        Promise.resolve(
          makeFakeSession({
            selectMailbox: () =>
              Promise.resolve({
                uidValidity: 1n,
                highestModSeq: null,
                exists: 1,
                supportsCondstore: false,
                supportsMove: false,
              }),
          }),
        ),
    });

    await expect(
      noMoveTransport.moveMessage(fastmail, {
        accountId: fastmail.accountId,
        sourceFolder: "INBOX",
        targetFolder: "Suspected Spam",
        currentUid: 44,
      }),
    ).rejects.toBeInstanceOf(ImapMoveUnsupportedError);
  });

  test("formats XOAUTH2 SASL payload cleanly", () => {
    const encoded = buildXoauth2SaslPayload("user@example.com", "abc.def");
    const decoded = Buffer.from(encoded, "base64").toString("utf8");
    expect(decoded).toBe(
      "user=user@example.com\u{1}auth=Bearer abc.def\u{1}\u{1}",
    );
  });
});

describe("Provider presets & MicrosoftGraphTransport", () => {
  test("defines presets for all 5 MailMate accounts with safe Gmail INBOX guard", () => {
    expect(MAILBOX_ACCOUNT_PRESETS).toHaveLength(5);
    expect(getProviderPresetByEmail("root@sjer.red")?.provider).toBe(
      "fastmail",
    );
    expect(
      getProviderPresetByEmail("shepherdjerred@gmail.com")?.watchedFolders.some(
        (f) => f.folderPath.toLowerCase().includes("all mail"),
      ),
    ).toBe(false);
    expect(getProviderPresetByEmail("jsheph032010@live.com")?.provider).toBe(
      "outlook_live",
    );
    expect(getProviderPresetByEmail("riotshielder@outlook.com")?.provider).toBe(
      "outlook_live",
    );
    expect(getProviderPresetByEmail("jshepherd43@gatech.edu")?.provider).toBe(
      "outlook_m365",
    );
  });

  test("MicrosoftGraphTransport requests Mail.ReadWrite and omits delete/expunge", () => {
    const graph = new MicrosoftGraphTransport();
    expect(MS_GRAPH_REQUIRED_SCOPES).toContain(
      "https://graph.microsoft.com/Mail.ReadWrite",
    );
    expect("deleteMessage" in graph).toBe(false);
    expect("expunge" in graph).toBe(false);
  });
});
