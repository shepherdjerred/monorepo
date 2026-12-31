import { Duplex } from "node:stream";
import { describe, expect, test } from "vitest";
import {
  ImapFrameParser,
  parseCapabilities,
  parseFetchFrames,
  parseListResponse,
  parseSearchUids,
  parseSelectResponse,
  quoteImapString,
} from "./imap-wire-parser.ts";
import { TlsImapSession } from "./tls-imap-driver.ts";
import type { AccountConnectionConfig } from "./types.ts";

function createMockImapPair(
  onCommand: (tag: string, cmd: string, reply: (wire: string) => void) => void,
) {
  const socket = new Duplex({
    read() {
      // Driven explicitly via socket.push().
    },
    write(chunk: Buffer | string, _encoding, callback) {
      const text = typeof chunk === "string" ? chunk : chunk.toString("utf8");
      for (const line of text.split("\r\n")) {
        if (line.length === 0) continue;
        const spaceIdx = line.indexOf(" ");
        const tag = line.slice(0, spaceIdx);
        const cmd = line.slice(spaceIdx + 1);
        onCommand(tag, cmd, (wire) => {
          socket.push(wire);
        });
      }
      callback();
    },
  });

  return {
    socket,
    sendServerBytes: (wire: string) => {
      socket.push(wire);
    },
  };
}

const TEST_ACCOUNT: AccountConnectionConfig = {
  accountId: "acct-fastmail",
  provider: "fastmail",
  emailAddress: "root@sjer.red",
  imapHost: "imap.fastmail.com",
  imapPort: 993,
  authMode: "app_password",
  transportKey: "imap_idle",
  credentials: {
    authMode: "app_password",
    username: "root@sjer.red",
    password: "app-password",
  },
  watchedFolders: [{ folderPath: "INBOX", watchMode: "idle" }],
};

describe("TlsImapSession parsers", () => {
  test("parses CRLF lines and binary literals split across arbitrary chunks", () => {
    const parser = new ImapFrameParser();
    const rawBody =
      "Subject: Receipt\r\nFrom: shop@example.com\r\n\r\nTotal $12";
    const wire = `* 1 FETCH (UID 42 MODSEQ (901) INTERNALDATE "30-Dec-2026 10:00:00 +0000" BODY[] {${String(Buffer.byteLength(rawBody))}}\r\n${rawBody})\r\nA001 OK FETCH completed\r\n`;

    const frames = [
      ...parser.push(Buffer.from(wire.slice(0, 20))),
      ...parser.push(Buffer.from(wire.slice(20, 75))),
      ...parser.push(Buffer.from(wire.slice(75))),
    ];
    expect(frames).toHaveLength(2);
    expect(frames[0]?.literals).toHaveLength(1);
    expect(new TextDecoder().decode(frames[0]?.literals[0])).toBe(rawBody);
    expect(frames[1]?.text).toBe("A001 OK FETCH completed");

    const parsed = parseFetchFrames(frames, "INBOX");
    expect(parsed).toHaveLength(1);
    expect(parsed[0]?.uid).toBe(42);
    expect(parsed[0]?.modSeq).toBe(901n);
    expect(parsed[0]?.receivedAt?.toISOString()).toBe(
      "2026-12-30T10:00:00.000Z",
    );
  });

  test("parses capabilities, LIST, SELECT, and SEARCH responses cleanly", () => {
    const caps = parseCapabilities([
      { text: "* OK [CAPABILITY IMAP4rev1 CONDSTORE MOVE]", literals: [] },
      { text: "* CAPABILITY IDLE LITERAL+", literals: [] },
    ]);
    expect(caps.has("CONDSTORE")).toBe(true);
    expect(caps.has("MOVE")).toBe(true);
    expect(caps.has("IDLE")).toBe(true);

    const folders = parseListResponse([
      { text: String.raw`* LIST (\HasNoChildren) "/" "INBOX"`, literals: [] },
      {
        text: String.raw`* LIST (\HasNoChildren) "/" "Finance/Receipts"`,
        literals: [],
      },
    ]);
    expect(folders).toEqual([
      { path: "INBOX", delimiter: "/" },
      { path: "Finance/Receipts", delimiter: "/" },
    ]);
    const name = 'Receipts "2026"';
    const wire = `* LIST () "/" {${String(name.length)}}\r\n${name}\r\n`;
    expect(
      parseListResponse(new ImapFrameParser().push(Buffer.from(wire))),
    ).toEqual([{ path: name, delimiter: "/" }]);

    expect(
      parseListResponse([
        {
          text: String.raw`* LIST (\HasChildren \Noselect) "/" "[Gmail]"`,
          literals: [],
        },
        {
          text: String.raw`* LIST (\All \HasNoChildren) "/" "[Gmail]/All Mail"`,
          literals: [],
        },
      ]),
    ).toEqual([
      { path: "[Gmail]", delimiter: "/", selectable: false },
      {
        path: "[Gmail]/All Mail",
        delimiter: "/",
        specialUse: String.raw`\all`,
      },
    ]);

    const selected = parseSelectResponse(
      [
        { text: "* 12 EXISTS", literals: [] },
        { text: "* OK [UIDVALIDITY 777] UIDs valid", literals: [] },
        { text: "* OK [HIGHESTMODSEQ 4500] Highest", literals: [] },
      ],
      caps,
    );
    expect(selected).toEqual({
      uidValidity: 777n,
      highestModSeq: 4500n,
      exists: 12,
      supportsCondstore: true,
      supportsMove: true,
    });

    // RFC 3501 UID SEARCH UID <N+1>:* can return UID <= sinceUid; parser filters it out.
    const uids = parseSearchUids(
      [{ text: "* SEARCH 10 15 12 18", literals: [] }],
      12,
    );
    expect(uids).toEqual([15, 18]);
    expect(quoteImapString(String.raw`a"b\c`)).toBe(String.raw`"a\"b\\c"`);
  });

  test("executes full ImapSessionDriver lifecycle over a mock stream", async () => {
    const receivedCommands: string[] = [];
    const emailBody = "Subject: Test\r\nFrom: bank@example.com\r\n\r\nHello";
    const { socket, sendServerBytes } = createMockImapPair(
      (tag, cmd, reply) => {
        receivedCommands.push(cmd);
        if (cmd === "CAPABILITY") {
          reply(
            `* CAPABILITY IMAP4rev1 CONDSTORE MOVE\r\n${tag} OK CAPABILITY\r\n`,
          );
        } else if (cmd.startsWith("LOGIN ")) {
          reply(`${tag} OK LOGIN\r\n`);
        } else if (cmd.startsWith("SELECT ")) {
          reply(
            `* 1 EXISTS\r\n* OK [UIDVALIDITY 555] ok\r\n* OK [HIGHESTMODSEQ 99] ok\r\n${tag} OK SELECT\r\n`,
          );
        } else if (cmd.startsWith("UID SEARCH ")) {
          reply(`* SEARCH 10 11\r\n${tag} OK SEARCH\r\n`);
        } else if (cmd.startsWith("UID FETCH ")) {
          reply(
            `* 1 FETCH (UID 11 INTERNALDATE "30-Dec-2026 12:00:00 +0000" BODY[] {${String(Buffer.byteLength(emailBody))}}\r\n${emailBody})\r\n${tag} OK FETCH\r\n`,
          );
        } else if (cmd === "LOGOUT") {
          reply(`* BYE Logging out\r\n${tag} OK LOGOUT\r\n`);
        }
      },
    );

    const session = new TlsImapSession(socket, { commandTimeoutMs: 5000 });
    const initPromise = session.initialize(TEST_ACCOUNT);
    sendServerBytes("* OK IMAP ready\r\n");
    await initPromise;

    const selected = await session.selectMailbox("INBOX");
    expect(selected.uidValidity).toBe(555n);
    expect(selected.supportsMove).toBe(true);

    const messages = await session.fetchSince({
      folderPath: "INBOX",
      sinceUid: 10,
      sinceModSeq: null,
    });
    expect(messages).toHaveLength(1);
    expect(messages[0]?.uid).toBe(11);
    expect(new TextDecoder().decode(messages[0]?.rawBytes)).toBe(emailBody);

    await session.disconnect();
    expect(receivedCommands.some((c) => c.includes("BODY.PEEK[]"))).toBe(true);
    expect(receivedCommands.at(-1)).toBe("LOGOUT");
  });
});
