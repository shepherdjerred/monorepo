import {
  extractEmailAddress,
  extractMessageIds,
} from "@shepherdjerred/antispam/engine/header-utils.ts";
import {
  MailboxClientError,
  type MailboxClientPort,
} from "@shepherdjerred/antispam/mailbox/client.ts";
import type { MailboxMessage } from "@shepherdjerred/antispam/mailbox/schemas.ts";

export const STANDARD_SENT_FOLDERS: readonly string[] = [
  "Sent",
  "Sent Items",
  "[Gmail]/Sent Mail",
];

const DEFAULT_SENT_INDEX_TTL_MS = 5 * 60 * 1000;
const DEFAULT_SENT_FOLDER_LIMIT = 200;

type CachedAccountSentIndex = {
  readonly expiresAtMs: number;
  readonly recipients: ReadonlySet<string>;
  readonly messageIds: ReadonlySet<string>;
};

export type MailboxSentIndexOptions = {
  readonly mailbox: MailboxClientPort;
  readonly now?: (() => Date) | undefined;
  readonly ttlMs?: number | undefined;
  readonly limitPerFolder?: number | undefined;
  readonly sentFolders?: readonly string[] | undefined;
};

function addNormalizedMessageId(
  target: Set<string>,
  raw: string | null | undefined,
): void {
  if (raw === null || raw === undefined) {
    return;
  }
  const bracketed = extractMessageIds(raw);
  if (bracketed.length > 0) {
    for (const id of bracketed) {
      target.add(id);
    }
    return;
  }
  const bare = raw
    .trim()
    .replaceAll(/^<+|>+$/gu, "")
    .toLowerCase();
  if (bare.length > 0) {
    target.add(bare);
  }
}

function indexSentMessage(
  message: MailboxMessage,
  recipients: Set<string>,
  messageIds: Set<string>,
): void {
  for (const addr of message.toAddresses) {
    const normalized = extractEmailAddress(addr);
    if (normalized !== null) {
      recipients.add(normalized);
    }
  }
  addNormalizedMessageId(messageIds, message.stableKey);
  for (const id of extractMessageIds(message.inReplyTo)) {
    messageIds.add(id);
  }
  for (const id of extractMessageIds(message.referencesHeader)) {
    messageIds.add(id);
  }
}

/**
 * Lightweight mailbox-backed index of outbound `Sent` recipients and thread
 * Message-IDs, cached per account with a short in-memory TTL.
 */
export class MailboxSentIndex {
  private readonly mailbox: MailboxClientPort;
  private readonly now: () => Date;
  private readonly ttlMs: number;
  private readonly limitPerFolder: number;
  private readonly sentFolders: readonly string[];
  private readonly cache = new Map<string, CachedAccountSentIndex>();

  constructor(options: MailboxSentIndexOptions) {
    this.mailbox = options.mailbox;
    this.now = options.now ?? (() => new Date());
    this.ttlMs = options.ttlMs ?? DEFAULT_SENT_INDEX_TTL_MS;
    this.limitPerFolder = options.limitPerFolder ?? DEFAULT_SENT_FOLDER_LIMIT;
    this.sentFolders = options.sentFolders ?? STANDARD_SENT_FOLDERS;
  }

  private async listSentFolderSafe(
    accountId: string,
    folderPath: string,
  ): Promise<readonly MailboxMessage[]> {
    try {
      return await this.mailbox.listMessages({
        accountId,
        folderPath,
        limit: this.limitPerFolder,
      });
    } catch (error) {
      if (
        error instanceof MailboxClientError &&
        (error.status === 404 || error.code === "NOT_FOUND")
      ) {
        return [];
      }
      throw error;
    }
  }

  private async getAccountIndex(
    accountId: string,
  ): Promise<CachedAccountSentIndex> {
    const nowMs = this.now().getTime();
    const cached = this.cache.get(accountId);
    if (cached !== undefined && cached.expiresAtMs > nowMs) {
      return cached;
    }

    const recipients = new Set<string>();
    const messageIds = new Set<string>();
    const folderResults = await Promise.all(
      this.sentFolders.map((folderPath) =>
        this.listSentFolderSafe(accountId, folderPath),
      ),
    );
    for (const messages of folderResults) {
      for (const message of messages) {
        indexSentMessage(message, recipients, messageIds);
      }
    }

    const entry: CachedAccountSentIndex = {
      expiresAtMs: nowMs + this.ttlMs,
      recipients,
      messageIds,
    };
    this.cache.set(accountId, entry);
    return entry;
  }

  async isSentRecipient(
    accountId: string,
    fromAddress: string,
  ): Promise<boolean> {
    const normalized = extractEmailAddress(fromAddress);
    if (normalized === null) {
      return false;
    }
    const index = await this.getAccountIndex(accountId);
    return index.recipients.has(normalized);
  }

  async isRepliedThread(
    accountId: string,
    inReplyTo: string | null | undefined,
    referencesHeader: string | null | undefined,
  ): Promise<boolean> {
    const candidates = [
      ...extractMessageIds(inReplyTo),
      ...extractMessageIds(referencesHeader),
    ];
    if (candidates.length === 0) {
      return false;
    }
    const index = await this.getAccountIndex(accountId);
    return candidates.some((id) => index.messageIds.has(id));
  }
}
