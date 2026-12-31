import { Duplex } from "node:stream";
import type { AccountConnectionConfig } from "@shepherdjerred/mailbox/transport/types.ts";
import { TlsImapSession } from "@shepherdjerred/mailbox/transport/tls-imap-driver.ts";

type FakeFolder = {
  readonly flags: string;
  readonly messages: Map<number, string>;
  uidValidity: number;
};

const OPEN_COMMAND = /^(?:SELECT|EXAMINE) "([^"]+)"$/u;

/** In-memory IMAP server for tests, spoken to through the real session. */
export class FakeImapServer {
  readonly commands: string[] = [];
  readonly folders = new Map<string, FakeFolder>();
  /** Some servers leave UIDNEXT out of their EXAMINE reply. */
  reportsUidNext = true;
  /** Runs once, after the next sender search is answered. */
  afterSearch: (() => void) | undefined;
  private opened: FakeFolder | undefined;

  addFolder(path: string, flags = String.raw`\HasNoChildren`): void {
    this.folders.set(path, { flags, messages: new Map(), uidValidity: 7 });
  }

  deliver(path: string, uid: number, raw: string): void {
    this.folder(path).messages.set(uid, raw);
  }

  folder(path: string): FakeFolder {
    const folder = this.folders.get(path);
    if (folder === undefined) throw new Error(`No folder ${path}`);
    return folder;
  }

  /** Bound, so it can be passed as a connector. */
  readonly connect = async (
    account: AccountConnectionConfig,
  ): Promise<TlsImapSession> => {
    const socket = new Duplex({
      read() {
        // Replies are pushed as commands arrive.
      },
      write: (chunk: Buffer, _encoding, callback) => {
        const line = chunk.toString("utf8").trim();
        const space = line.indexOf(" ");
        const tag = line.slice(0, space);
        const command = line.slice(space + 1);
        this.commands.push(command);
        socket.push(
          this.isMissingFolder(command)
            ? `${tag} NO [NONEXISTENT] Mailbox doesn't exist\r\n`
            : `${this.reply(command)}${tag} OK done\r\n`,
        );
        callback();
      },
    });
    const session = new TlsImapSession(socket);
    socket.push("* OK ready\r\n");
    await session.initialize(account);
    return session;
  };

  private isMissingFolder(command: string): boolean {
    const path = OPEN_COMMAND.exec(command)?.[1];
    return path !== undefined && !this.folders.has(path);
  }

  private reply(command: string): string {
    if (command === "CAPABILITY") {
      return "* CAPABILITY IMAP4rev1 SPECIAL-USE LIST-EXTENDED\r\n";
    }
    if (command.startsWith("LIST ")) {
      return [...this.folders]
        .map(([path, { flags }]) => `* LIST (${flags}) "/" "${path}"\r\n`)
        .join("");
    }
    const open = OPEN_COMMAND.exec(command)?.[1];
    if (open !== undefined) return this.open(this.folder(open));
    if (command.startsWith("UID SEARCH ")) return this.search(command);
    if (command.startsWith("UID FETCH ")) return this.fetch(command);
    return "";
  }

  private open(folder: FakeFolder): string {
    this.opened = folder;
    const next = Math.max(0, ...folder.messages.keys()) + 1;
    return [
      `* ${String(folder.messages.size)} EXISTS\r\n`,
      `* OK [UIDVALIDITY ${String(folder.uidValidity)}] ok\r\n`,
      this.reportsUidNext ? `* OK [UIDNEXT ${String(next)}] ok\r\n` : "",
    ].join("");
  }

  private search(command: string): string {
    if (command === "UID SEARCH UID *") {
      const newest = Math.max(0, ...(this.opened?.messages.keys() ?? []));
      return `* SEARCH ${String(newest)}\r\n`;
    }
    const range = / UID (\d+):(\d+|\*)/u.exec(command);
    const from = Number(range?.[1] ?? "1");
    const through =
      range?.[2] === undefined || range[2] === "*"
        ? Number.POSITIVE_INFINITY
        : Number(range[2]);
    const senders = [...command.matchAll(/FROM "([^"]+)"/gu)].map(
      (match) => match[1] ?? "",
    );
    const uids = [...(this.opened?.messages ?? [])]
      .filter(([uid, raw]) => {
        const header = /^From: (.*)$/mu.exec(raw)?.[1] ?? "";
        return (
          uid >= from &&
          uid <= through &&
          (senders.length === 0 ||
            senders.some((sender) => header.includes(sender)))
        );
      })
      .map(([uid]) => String(uid));
    const hook = this.afterSearch;
    this.afterSearch = undefined;
    hook?.();
    return `* SEARCH ${uids.join(" ")}\r\n`;
  }

  private fetch(command: string): string {
    const uids = /^UID FETCH ([\d,]+) /u.exec(command)?.[1] ?? "";
    const limit = Number(/<0\.(\d+)>/u.exec(command)?.[1] ?? "Infinity");
    return uids
      .split(",")
      .map((uid) => {
        const whole = this.opened?.messages.get(Number(uid)) ?? "";
        const raw = whole.slice(0, limit);
        return `* 1 FETCH (UID ${uid} BODY[] {${String(Buffer.byteLength(raw))}}\r\n${raw})\r\n`;
      })
      .join("");
  }
}
