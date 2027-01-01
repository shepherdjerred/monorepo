import tls from "node:tls";
import type { Duplex } from "node:stream";
import { createLogger } from "@shepherdjerred/otel-ts/logger";
import {
  buildSenderSearchCommands,
  type ArchiveImapSession,
  type ArchiveSearch,
  type ExaminedMailbox,
} from "./imap-archive.ts";
import {
  buildXoauth2SaslPayload,
  ImapIdleDroppedError,
  type ImapFetchParams,
  type ImapSessionDriver,
  type SelectedMailboxState,
} from "./imap-idle.ts";
import {
  ImapFrameParser,
  parseCapabilities,
  parseFetchFrames,
  parseListResponse,
  parseSearchUids,
  parseSelectResponse,
  parseUidNext,
  quoteImapString,
  type ImapFrame,
} from "./imap-wire-parser.ts";
import type {
  AccountConnectionConfig,
  FolderInfo,
  RawTransportMessage,
} from "./types.ts";

const logger = createLogger({ service: "mailbox", module: "tls-imap-driver" });
const DEFAULT_COMMAND_TIMEOUT_MS = 30_000;
const DEFAULT_MAX_MESSAGES_PER_FETCH = 50;

type PendingCommand = {
  readonly tag: string | null;
  readonly frames: ImapFrame[];
  readonly resolve: (frames: readonly ImapFrame[]) => void;
  readonly reject: (err: Error) => void;
  readonly timer: ReturnType<typeof setTimeout>;
};

export type TlsImapDriverOptions = {
  readonly commandTimeoutMs?: number;
  readonly maxMessagesPerFetch?: number;
};

/**
 * Native `node:tls` IMAP session implementing `ImapSessionDriver`.
 * Uses `BODY.PEEK[]` so fetched messages are never marked `\Seen`.
 */
export class TlsImapSession implements ImapSessionDriver, ArchiveImapSession {
  private readonly socket: Duplex;
  private readonly parser = new ImapFrameParser();
  private readonly commandTimeoutMs: number;
  private readonly maxMessagesPerFetch: number;
  private readonly capabilities = new Set<string>();
  private tagCounter = 0;
  private pending: PendingCommand | null = null;
  private closed = false;

  constructor(socket: Duplex, options: TlsImapDriverOptions = {}) {
    this.socket = socket;
    this.commandTimeoutMs =
      options.commandTimeoutMs ?? DEFAULT_COMMAND_TIMEOUT_MS;
    this.maxMessagesPerFetch =
      options.maxMessagesPerFetch ?? DEFAULT_MAX_MESSAGES_PER_FETCH;

    socket.on("data", (chunk: Buffer) => {
      const frames = this.parser.push(chunk);
      for (const frame of frames) {
        this.handleFrame(frame);
      }
    });
    socket.on("error", (err: Error) => {
      this.failPending(err);
    });
    socket.on("close", () => {
      this.closed = true;
      this.failPending(new Error("IMAP TLS socket closed unexpectedly"));
    });
  }

  private failPending(error: Error): void {
    const active = this.pending;
    if (active === null) return;
    this.pending = null;
    clearTimeout(active.timer);
    active.reject(error);
  }

  private handleFrame(frame: ImapFrame): void {
    const active = this.pending;
    if (active === null) return;
    if (active.tag === null) {
      this.pending = null;
      clearTimeout(active.timer);
      if (/^\*\s+(?:OK|PREAUTH)\b/iu.test(frame.text)) {
        active.resolve([frame]);
      } else {
        active.reject(new Error(`Unexpected IMAP greeting: ${frame.text}`));
      }
      return;
    }

    if (frame.text.startsWith(`${active.tag} `)) {
      this.pending = null;
      clearTimeout(active.timer);
      const rest = frame.text.slice(active.tag.length + 1);
      if (/^OK\b/iu.test(rest)) {
        active.frames.push(frame);
        active.resolve(active.frames);
      } else {
        active.reject(
          new Error(`IMAP command failed (${active.tag}): ${rest}`),
        );
      }
      return;
    }

    active.frames.push(frame);
  }

  private waitForGreeting(): Promise<readonly ImapFrame[]> {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.failPending(new Error("Timed out waiting for IMAP greeting"));
      }, this.commandTimeoutMs);
      this.pending = { tag: null, frames: [], resolve, reject, timer };
    });
  }

  private sendCommand(command: string): Promise<readonly ImapFrame[]> {
    if (this.closed) {
      return Promise.reject(new Error("IMAP session is closed"));
    }
    this.tagCounter += 1;
    const tag = `A${String(this.tagCounter).padStart(4, "0")}`;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.failPending(
          new Error(
            `IMAP command ${tag} timed out after ${String(this.commandTimeoutMs)}ms`,
          ),
        );
      }, this.commandTimeoutMs);
      this.pending = { tag, frames: [], resolve, reject, timer };
      this.socket.write(`${tag} ${command}\r\n`);
    });
  }

  private absorbCapabilities(frames: readonly ImapFrame[]): void {
    for (const cap of parseCapabilities(frames)) {
      this.capabilities.add(cap);
    }
  }

  async initialize(account: AccountConnectionConfig): Promise<void> {
    const greeting = await this.waitForGreeting();
    this.absorbCapabilities(greeting);
    this.absorbCapabilities(await this.sendCommand("CAPABILITY"));

    const authCommand =
      account.credentials.authMode === "app_password"
        ? `LOGIN ${quoteImapString(account.credentials.username)} ${quoteImapString(account.credentials.password)}`
        : `AUTHENTICATE XOAUTH2 ${buildXoauth2SaslPayload(
            account.credentials.username,
            account.credentials.accessToken,
          )}`;
    this.absorbCapabilities(await this.sendCommand(authCommand));

    this.absorbCapabilities(await this.sendCommand("CAPABILITY"));
  }

  async listMailboxes(): Promise<readonly FolderInfo[]> {
    // Some servers send special-use flags only when asked (RFC 6154).
    const wantsReturn =
      this.capabilities.has("SPECIAL-USE") &&
      this.capabilities.has("LIST-EXTENDED");
    const frames = await this.sendCommand(
      wantsReturn ? 'LIST "" "*" RETURN (SPECIAL-USE)' : 'LIST "" "*"',
    );
    return parseListResponse(frames);
  }

  async selectMailbox(folderPath: string): Promise<SelectedMailboxState> {
    const frames = await this.sendCommand(
      `SELECT ${quoteImapString(folderPath)}`,
    );
    return parseSelectResponse(frames, this.capabilities);
  }

  async fetchSince(
    params: ImapFetchParams,
  ): Promise<readonly RawTransportMessage[]> {
    const range =
      params.sinceUid > 0 ? `${String(params.sinceUid + 1)}:*` : "1:*";
    const searchFrames = await this.sendCommand(`UID SEARCH UID ${range}`);
    const matchingUids = parseSearchUids(searchFrames, params.sinceUid);
    if (matchingUids.length === 0) {
      return [];
    }

    const batch =
      params.sinceUid === 0
        ? matchingUids.slice(-this.maxMessagesPerFetch)
        : matchingUids.slice(0, this.maxMessagesPerFetch);
    const uidSet = batch.join(",");
    const fetchFrames = await this.sendCommand(
      `UID FETCH ${uidSet} (UID INTERNALDATE BODY.PEEK[])`,
    );
    return parseFetchFrames(fetchFrames, params.folderPath);
  }

  /** Opens a folder read-only: the server refuses changes in this state. */
  async examineMailbox(folderPath: string): Promise<ExaminedMailbox> {
    const frames = await this.sendCommand(
      `EXAMINE ${quoteImapString(folderPath)}`,
    );
    const { uidValidity, exists } = parseSelectResponse(
      frames,
      this.capabilities,
    );
    const uidNext = parseUidNext(frames);
    if (uidNext !== null) return { uidValidity, uidNext };
    // A server may leave UIDNEXT out, so ask for the newest message instead.
    const newest =
      exists === 0 ? [] : await this.sendCommand("UID SEARCH UID *");
    return {
      uidValidity,
      uidNext: (parseSearchUids(newest, 0).at(-1) ?? 0) + 1,
    };
  }

  async searchSenders(search: ArchiveSearch): Promise<readonly number[]> {
    const uids = new Set<number>();
    for (const command of buildSenderSearchCommands(search)) {
      const frames = await this.sendCommand(command);
      for (const uid of parseSearchUids(frames, search.afterUid)) {
        uids.add(uid);
      }
    }
    return [...uids].toSorted((a, b) => a - b);
  }

  async peekMessages(
    folderPath: string,
    uids: readonly number[],
    maxBytesPerMessage: number,
  ): Promise<readonly RawTransportMessage[]> {
    if (uids.length === 0) return [];
    const frames = await this.sendCommand(
      `UID FETCH ${uids.join(",")} (UID INTERNALDATE BODY.PEEK[]<0.${String(maxBytesPerMessage)}>)`,
    );
    return parseFetchFrames(frames, folderPath);
  }

  idle(): Promise<void> {
    return Promise.reject(
      new ImapIdleDroppedError("TlsImapSession uses polling fallback"),
    );
  }

  async createMailbox(folderPath: string): Promise<void> {
    await this.sendCommand(`CREATE ${quoteImapString(folderPath)}`);
  }

  async moveUid(
    _sourceFolder: string,
    uid: number,
    targetFolder: string,
  ): Promise<{ readonly newUid: number | null }> {
    const frames = await this.sendCommand(
      `UID MOVE ${String(uid)} ${quoteImapString(targetFolder)}`,
    );
    for (const frame of frames) {
      const copyUid = /\[COPYUID\s+\d+\s+\d+\s+(\d+)\]/iu.exec(frame.text);
      if (copyUid?.[1] !== undefined) {
        return { newUid: Number.parseInt(copyUid[1], 10) };
      }
    }
    return { newUid: null };
  }

  async disconnect(): Promise<void> {
    if (this.closed) return;
    try {
      await this.sendCommand("LOGOUT");
    } catch (error) {
      logger.debug("imap_logout_failed_during_disconnect", { error });
    } finally {
      this.closed = true;
      this.socket.destroy();
    }
  }
}

export async function connectTlsImapSession(
  account: AccountConnectionConfig,
  options: TlsImapDriverOptions = {},
): Promise<TlsImapSession> {
  const socket = tls.connect({
    host: account.imapHost,
    port: account.imapPort,
    servername: account.imapHost,
  });
  const session = new TlsImapSession(socket, options);
  try {
    await session.initialize(account);
    return session;
  } catch (error) {
    socket.destroy();
    throw error;
  }
}
