import type { FolderInfo, RawTransportMessage } from "./types.ts";

export type ExaminedMailbox = {
  readonly uidValidity: bigint;
  /** Every message in the folder when it was opened is below this UID. */
  readonly uidNext: number;
};

export type ArchiveSearch = {
  readonly afterUid: number;
  /** Newest UID to look at, so mail arriving meanwhile waits for next time. */
  readonly throughUid: number;
  readonly since: Date;
  readonly senderDomains: readonly string[];
};

/**
 * Read-only view of an IMAP session, used for mail outside INBOX. It has no
 * call that can change a flag, a message, or a folder.
 */
export type ArchiveImapSession = {
  readonly listMailboxes: () => Promise<readonly FolderInfo[]>;
  readonly examineMailbox: (folderPath: string) => Promise<ExaminedMailbox>;
  /** UIDs that match, ascending. */
  readonly searchSenders: (search: ArchiveSearch) => Promise<readonly number[]>;
  readonly peekMessages: (
    folderPath: string,
    uids: readonly number[],
    maxBytesPerMessage: number,
  ) => Promise<readonly RawTransportMessage[]>;
  readonly disconnect: () => Promise<void>;
};

const EXCLUDED_SPECIAL_USE = new Set([
  String.raw`\junk`,
  String.raw`\trash`,
  String.raw`\drafts`,
  String.raw`\sent`,
]);

/** For servers that do not send special-use flags. */
const EXCLUDED_NAMES = new Set([
  "inbox",
  "junk",
  "junk mail",
  "junk email",
  "spam",
  "suspected spam",
  "trash",
  "deleted items",
  "drafts",
  "sent",
  "sent mail",
  "sent items",
]);

/**
 * Folders that hold received mail outside INBOX. A folder flagged `\All`
 * (Gmail's All Mail) holds everything, so it is searched alone; otherwise every
 * folder is, except INBOX, junk, trash, drafts, and sent.
 */
export function selectArchiveFolders(
  folders: readonly FolderInfo[],
): readonly string[] {
  const all = folders.find((folder) => folder.specialUse === String.raw`\all`);
  if (all !== undefined) return [all.path];
  return folders
    .filter(
      (folder) =>
        folder.selectable !== false &&
        !EXCLUDED_SPECIAL_USE.has(folder.specialUse ?? "") &&
        !EXCLUDED_NAMES.has(folder.path.trim().toLowerCase()),
    )
    .map((folder) => folder.path);
}

const MONTHS = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
];
/** Keeps each command line under the 1,000 octets RFC 2683 recommends. */
const DOMAINS_PER_SEARCH = 10;

/** IMAP date, e.g. `4-Jul-2026`. */
function imapDate(date: Date): string {
  const month = MONTHS[date.getUTCMonth()] ?? "";
  return `${String(date.getUTCDate())}-${month}-${String(date.getUTCFullYear())}`;
}

/** `UID SEARCH` commands that together cover every sender domain. */
export function buildSenderSearchCommands(
  search: ArchiveSearch,
): readonly string[] {
  const commands: string[] = [];
  for (
    let start = 0;
    start < search.senderDomains.length;
    start += DOMAINS_PER_SEARCH
  ) {
    const keys = search.senderDomains
      .slice(start, start + DOMAINS_PER_SEARCH)
      .map((domain) => `FROM "${domain}"`);
    // IMAP's OR takes exactly two keys: OR a OR b c.
    const anySender = keys.reduceRight((rest, key) => `OR ${key} ${rest}`);
    commands.push(
      `UID SEARCH UID ${String(search.afterUid + 1)}:${String(search.throughUid)} SINCE ${imapDate(search.since)} ${anySender}`,
    );
  }
  return commands;
}
