import {
  FINANCE_SENDER_DOMAINS,
  financeRawBody,
  isFinanceSenderMail,
} from "@shepherdjerred/mailbox/finance/relevance.ts";
import {
  selectArchiveFolders,
  type ArchiveImapSession,
} from "@shepherdjerred/mailbox/transport/imap-archive.ts";
import type {
  AccountConnectionConfig,
  NormalizedEmailMessage,
  RawTransportMessage,
} from "@shepherdjerred/mailbox/transport/types.ts";
import { parseRawEmail } from "./parse-email.ts";
import type {
  EventHub,
  MailboxFolderRecord,
  MailboxStore,
} from "./store-types.ts";

const DAY_MS = 86_400_000;

export const ARCHIVE_LIMITS = {
  /** How far back the first search goes. */
  lookbackDays: 180,
  /** Messages downloaded per account in one pass. */
  messagesPerPass: 25,
  /** Messages downloaded, stored, and checkpointed together. */
  messagesPerFetch: 5,
  /** Attachments normally follow the text, so the start is enough. */
  maxBytesPerMessage: 1024 * 1024,
  /** Second try, one message at a time, when the start held no text. */
  maxBytesWithoutText: 16 * 1024 * 1024,
  /** Wait between passes once an account has no backlog. */
  caughtUpIntervalMs: 10 * 60_000,
} as const;

export type ArchiveConnector = (
  account: AccountConnectionConfig,
) => Promise<ArchiveImapSession>;

export type ArchivePassSummary = {
  readonly storedCount: number;
  /** Already stored, from INBOX or an earlier pass. */
  readonly knownCount: number;
  /** Matched the server's search but is not finance mail. */
  readonly rejectedCount: number;
  readonly hasMore: boolean;
};

type ArchiveSyncDeps = {
  readonly store: MailboxStore;
  readonly eventHub: EventHub;
  readonly connect: ArchiveConnector;
  readonly now?: () => Date;
};

type PassCounts = { stored: number; known: number; rejected: number };

/**
 * Finds finance mail outside INBOX, oldest first, and stores it once.
 *
 * The position is the folder's `lastSeenUid`, saved after every small batch, so
 * a restart continues where the last pass stopped. A message that is already
 * stored is left alone whatever folder it is recorded in: Gmail lists each
 * INBOX message in All Mail too, and treating that as a move would send it back
 * and forth on every poll. Only a new UID in the same folder is recorded.
 */
export class ArchiveSync {
  private readonly deps: ArchiveSyncDeps;
  private readonly now: () => Date;
  private readonly nextPassAt = new Map<string, number>();

  constructor(deps: ArchiveSyncDeps) {
    this.deps = deps;
    this.now = deps.now ?? (() => new Date());
  }

  /** Runs a pass, unless the account caught up recently. */
  async runIfDue(
    account: AccountConnectionConfig,
  ): Promise<ArchivePassSummary | undefined> {
    const startedAt = this.now().getTime();
    if (startedAt < (this.nextPassAt.get(account.accountId) ?? 0)) {
      return undefined;
    }
    const summary = await this.runPass(account);
    if (!summary.hasMore) {
      this.nextPassAt.set(
        account.accountId,
        startedAt + ARCHIVE_LIMITS.caughtUpIntervalMs,
      );
    }
    return summary;
  }

  private async runPass(
    account: AccountConnectionConfig,
  ): Promise<ArchivePassSummary> {
    const counts: PassCounts = { stored: 0, known: 0, rejected: 0 };
    let budget: number = ARCHIVE_LIMITS.messagesPerPass;
    const session = await this.deps.connect(account);
    try {
      const folders = selectArchiveFolders(await session.listMailboxes());
      for (const folderPath of folders) {
        const result = await this.syncFolder({
          session,
          accountId: account.accountId,
          folderPath,
          budget,
          counts,
        });
        budget -= result.fetched;
        if (result.hasMore) return summarize(counts, true);
      }
      return summarize(counts, false);
    } finally {
      await session.disconnect();
    }
  }

  private async syncFolder(input: {
    readonly session: ArchiveImapSession;
    readonly accountId: string;
    readonly folderPath: string;
    readonly budget: number;
    readonly counts: PassCounts;
  }): Promise<{ readonly fetched: number; readonly hasMore: boolean }> {
    const { session, folderPath } = input;
    const folder = await this.deps.store.getOrCreateFolder(
      input.accountId,
      folderPath,
      "rescue_poll",
    );
    const { uidValidity, uidNext } = await session.examineMailbox(folderPath);
    const afterUid =
      folder.uidValidity === uidValidity ? folder.lastSeenUid : 0;
    const newestUid = uidNext - 1;
    if (newestUid <= afterUid) {
      return { fetched: 0, hasMore: false };
    }

    const matches = await session.searchSenders({
      afterUid,
      throughUid: newestUid,
      since: new Date(
        this.now().getTime() - ARCHIVE_LIMITS.lookbackDays * DAY_MS,
      ),
      senderDomains: FINANCE_SENDER_DOMAINS,
    });
    const page = matches.slice(0, input.budget);
    const checkpoint = (lastSeenUid: number) =>
      this.deps.store.updateFolderCursor(folder.id, {
        folderPath,
        uidValidity,
        highestModSeq: null,
        lastSeenUid,
      });

    for (
      let start = 0;
      start < page.length;
      start += ARCHIVE_LIMITS.messagesPerFetch
    ) {
      const uids = page.slice(start, start + ARCHIVE_LIMITS.messagesPerFetch);
      const messages = await session.peekMessages(
        folderPath,
        uids,
        ARCHIVE_LIMITS.maxBytesPerMessage,
      );
      for (const message of messages) {
        input.counts[await this.storeMessage(session, folder, message)] += 1;
      }
      await checkpoint(uids.at(-1) ?? afterUid);
    }

    const hasMore = page.length < matches.length;
    if (!hasMore) {
      await checkpoint(newestUid);
    }
    return { fetched: page.length, hasMore };
  }

  private async storeMessage(
    session: ArchiveImapSession,
    folder: MailboxFolderRecord,
    message: RawTransportMessage,
  ): Promise<keyof PassCounts> {
    const parsed = parseRawEmail(message.rawBytes, {
      gmailMessageId: message.gmailMessageId,
      fallbackReceivedAt: message.receivedAt,
    });
    // The server matches any part of the From header, such as a display name.
    const isFinance = isFinanceSenderMail({
      sender: parsed.fromAddress,
      subject: parsed.subject,
      listUnsubscribe: parsed.listUnsubscribe,
    });
    if (!isFinance) return "rejected";

    const existing = await this.deps.store.findMessageByStableKey(
      folder.accountId,
      parsed.stableKey,
    );
    if (existing !== undefined) {
      // The folder was renumbered: a later move needs the UID it has now.
      if (
        existing.folderId === folder.id &&
        existing.currentUid !== message.uid
      ) {
        const moved = await this.deps.store.moveMessageWithEvent({
          messageId: existing.id,
          targetFolderId: folder.id,
          targetFolderPath: folder.folderPath,
          newUid: message.uid,
        });
        await this.deps.eventHub.publish(moved.event);
      }
      return "known";
    }

    const complete = await withText(session, message, parsed);
    const { event } = await this.deps.store.insertMessageWithEvent({
      accountId: folder.accountId,
      folderId: folder.id,
      folderPath: folder.folderPath,
      currentUid: message.uid,
      s3RawKey: `mailbox/${folder.accountId}/${complete.contentSha256}.eml`,
      rawBody: financeRawBody(complete, folder.folderPath),
      parsed: complete,
    });
    await this.deps.eventHub.publish(event);
    return "stored";
  }
}

/** Downloads more of a cut-off message whose text had not started yet. */
async function withText(
  session: ArchiveImapSession,
  message: RawTransportMessage,
  parsed: NormalizedEmailMessage,
): Promise<NormalizedEmailMessage> {
  const isCutOff =
    message.rawBytes.byteLength >= ARCHIVE_LIMITS.maxBytesPerMessage;
  if (!isCutOff || parsed.bodyText.length > 0) return parsed;
  const [longer] = await session.peekMessages(
    message.folderPath,
    [message.uid],
    ARCHIVE_LIMITS.maxBytesWithoutText,
  );
  if (longer === undefined) return parsed;
  const complete = parseRawEmail(longer.rawBytes, {
    gmailMessageId: message.gmailMessageId,
    fallbackReceivedAt: message.receivedAt,
  });
  // A key made from the content has to stay the one later passes compute.
  return { ...complete, stableKey: parsed.stableKey };
}

function summarize(counts: PassCounts, hasMore: boolean): ArchivePassSummary {
  return {
    storedCount: counts.stored,
    knownCount: counts.known,
    rejectedCount: counts.rejected,
    hasMore,
  };
}
