import type { SelectedMailboxState } from "./imap-idle.ts";
import type { FolderInfo, RawTransportMessage } from "./types.ts";

const CRLF = Buffer.from("\r\n");

export type ImapFrame = {
  readonly text: string;
  readonly literals: readonly Uint8Array[];
};

export function quoteImapString(value: string): string {
  const escaped = value
    .replaceAll("\\", String.raw`\\`)
    .replaceAll('"', String.raw`\"`);
  return `"${escaped}"`;
}

/**
 * Incremental IMAP wire-protocol frame parser supporting CRLF-delimited lines
 * and `{N}\r\n` binary literals split across arbitrary TCP chunks.
 */
export class ImapFrameParser {
  private buffer: Buffer = Buffer.alloc(0);
  private received: Uint8Array[] = [];
  private receivedBytes = 0;
  private pendingText = "";
  private pendingLiterals: Uint8Array[] = [];
  private awaitingLiteralBytes: number | null = null;

  push(chunk: Buffer | Uint8Array): readonly ImapFrame[] {
    this.received.push(chunk);
    this.receivedBytes += chunk.length;
    // Join a large literal once, not again for every chunk of it.
    if (
      this.buffer.length + this.receivedBytes <
      (this.awaitingLiteralBytes ?? 0)
    ) {
      return [];
    }
    this.buffer = Buffer.concat([this.buffer, ...this.received]);
    this.received = [];
    this.receivedBytes = 0;
    const frames: ImapFrame[] = [];
    while (this.tryConsumeStep(frames)) {
      // Drain all complete frames in the buffer.
    }
    return frames;
  }

  private tryConsumeStep(frames: ImapFrame[]): boolean {
    if (this.awaitingLiteralBytes !== null) {
      if (this.buffer.length < this.awaitingLiteralBytes) {
        return false;
      }
      const literal = new Uint8Array(
        this.buffer.subarray(0, this.awaitingLiteralBytes),
      );
      this.buffer = this.buffer.subarray(this.awaitingLiteralBytes);
      this.pendingLiterals.push(literal);
      this.awaitingLiteralBytes = null;
      return true;
    }

    const crlfIndex = this.buffer.indexOf(CRLF);
    if (crlfIndex === -1) {
      return false;
    }

    const line = this.buffer.subarray(0, crlfIndex).toString("utf8");
    this.buffer = this.buffer.subarray(crlfIndex + 2);
    this.pendingText += line;

    const literalMatch = /\{(\d+)\}$/u.exec(line);
    if (literalMatch?.[1] !== undefined) {
      this.awaitingLiteralBytes = Number.parseInt(literalMatch[1], 10);
      return true;
    }

    frames.push({
      text: this.pendingText,
      literals: this.pendingLiterals,
    });
    this.pendingText = "";
    this.pendingLiterals = [];
    return true;
  }
}

export function parseCapabilities(frames: readonly ImapFrame[]): Set<string> {
  const caps = new Set<string>();
  for (const frame of frames) {
    const capMatch = /^\* CAPABILITY (\S.*)$/iu.exec(frame.text);
    const bracketMatch = /\[CAPABILITY ([^\s\][][^\]]*)\]/iu.exec(frame.text);
    const raw = capMatch?.[1] ?? bracketMatch?.[1];
    if (raw === undefined) continue;
    for (const token of raw.trim().split(/\s+/u)) {
      if (token.length > 0) {
        caps.add(token.toUpperCase());
      }
    }
  }
  return caps;
}

const SPECIAL_USE_FLAG = /^\\(?:all|archive|drafts|flagged|junk|sent|trash)$/iu;

function parseListFlags(raw: string): Partial<FolderInfo> {
  const flags = raw.split(/\s+/u);
  const specialUse = flags.find((flag) => SPECIAL_USE_FLAG.test(flag));
  const unselectable = flags.some((flag) =>
    /^\\(?:noselect|nonexistent)$/iu.test(flag),
  );
  return {
    ...(specialUse === undefined
      ? {}
      : { specialUse: specialUse.toLowerCase() }),
    ...(unselectable ? { selectable: false } : {}),
  };
}

/** A mailbox name comes as an atom, a quoted string, or a literal. */
function parseMailboxName(
  raw: string,
  literals: readonly Uint8Array[],
): string {
  if (/^\{\d+\}$/u.test(raw)) {
    return new TextDecoder().decode(literals.at(-1));
  }
  return raw.startsWith('"') && raw.endsWith('"')
    ? raw
        .slice(1, -1)
        .replaceAll(String.raw`\"`, '"')
        .replaceAll(String.raw`\\`, "\\")
    : raw;
}

export function parseListResponse(
  frames: readonly ImapFrame[],
): readonly FolderInfo[] {
  const folders: FolderInfo[] = [];
  for (const frame of frames) {
    const match = /^\* LIST \(([^)]*)\) (?:"([^"]*)"|NIL) (\S.*)$/iu.exec(
      frame.text,
    );
    if (match === null) continue;
    const path = parseMailboxName((match[3] ?? "").trim(), frame.literals);
    if (path.length === 0) continue;
    folders.push({
      path,
      delimiter: match[2] ?? "/",
      ...parseListFlags(match[1] ?? ""),
    });
  }
  return folders;
}

export function parseSelectResponse(
  frames: readonly ImapFrame[],
  capabilities: ReadonlySet<string>,
): SelectedMailboxState {
  let uidValidity = 0n;
  let highestModSeq: bigint | null = null;
  let exists = 0;

  for (const frame of frames) {
    const uidValMatch = /\[UIDVALIDITY\s+(\d+)\]/iu.exec(frame.text);
    if (uidValMatch?.[1] !== undefined) {
      uidValidity = BigInt(uidValMatch[1]);
    }
    const modSeqMatch = /\[HIGHESTMODSEQ\s+(\d+)\]/iu.exec(frame.text);
    if (modSeqMatch?.[1] !== undefined) {
      highestModSeq = BigInt(modSeqMatch[1]);
    }
    const existsMatch = /^\*\s+(\d+)\s+EXISTS\b/iu.exec(frame.text);
    if (existsMatch?.[1] !== undefined) {
      exists = Number.parseInt(existsMatch[1], 10);
    }
  }

  return {
    uidValidity,
    highestModSeq,
    exists,
    supportsCondstore: capabilities.has("CONDSTORE"),
    supportsMove: capabilities.has("MOVE"),
  };
}

/** `UIDNEXT` from EXAMINE: every message now in the folder is below it. */
export function parseUidNext(frames: readonly ImapFrame[]): number | null {
  for (const frame of frames) {
    const match = /\[UIDNEXT\s+(\d+)\]/iu.exec(frame.text);
    if (match?.[1] !== undefined) return Number.parseInt(match[1], 10);
  }
  return null;
}

export function parseSearchUids(
  frames: readonly ImapFrame[],
  sinceUid: number,
): readonly number[] {
  const uids: number[] = [];
  for (const frame of frames) {
    const match = /^\* SEARCH(?: (\S.*))?$/iu.exec(frame.text);
    const body = match?.[1]?.trim();
    if (body === undefined || body.length === 0) continue;
    for (const token of body.split(/\s+/u)) {
      const uid = Number.parseInt(token, 10);
      if (Number.isInteger(uid) && uid > sinceUid) {
        uids.push(uid);
      }
    }
  }
  return uids.toSorted((a, b) => a - b);
}

export function parseFetchFrames(
  frames: readonly ImapFrame[],
  folderPath: string,
): readonly RawTransportMessage[] {
  const messages: RawTransportMessage[] = [];
  for (const frame of frames) {
    if (!/^\*\s+\d+\s+FETCH\b/iu.test(frame.text)) continue;
    const rawBytes = frame.literals[0];
    const uidMatch = /\bUID\s+(\d+)\b/iu.exec(frame.text);
    if (rawBytes === undefined || uidMatch?.[1] === undefined) continue;
    const uid = Number.parseInt(uidMatch[1], 10);
    const modSeqMatch = /\bMODSEQ\s+\((\d+)\)/iu.exec(frame.text);
    const dateMatch = /\bINTERNALDATE\s+"([^"]+)"/iu.exec(frame.text);
    const parsedDate =
      dateMatch?.[1] === undefined ? undefined : new Date(dateMatch[1]);
    messages.push({
      uid,
      folderPath,
      rawBytes,
      ...(modSeqMatch?.[1] === undefined
        ? {}
        : { modSeq: BigInt(modSeqMatch[1]) }),
      ...(parsedDate !== undefined && !Number.isNaN(parsedDate.getTime())
        ? { receivedAt: parsedDate }
        : {}),
    });
  }
  return messages;
}
