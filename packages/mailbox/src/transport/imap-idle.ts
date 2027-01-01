import { createLogger } from "@shepherdjerred/otel-ts/logger";
import { sleepAbortable } from "./poll-loop.ts";
import type {
  AccountConnectionConfig,
  FetchDeltaResult,
  FolderInfo,
  FolderSyncCursor,
  IdleEvent,
  IdleHandle,
  MailboxTransport,
  MoveMessageRequest,
  MoveMessageResult,
  RawTransportMessage,
} from "./types.ts";

const logger = createLogger({ service: "mailbox", module: "imap-idle" });

export class GmailFolderGuardError extends Error {
  constructor(folderPath: string) {
    super(
      `Gmail folder guard rejected "${folderPath}": Gmail sync must watch INBOX (or explicit non-aggregate folders), never [Gmail]/All Mail`,
    );
    this.name = "GmailFolderGuardError";
  }
}

export class ImapMoveUnsupportedError extends Error {
  constructor(folderPath: string) {
    super(
      `IMAP server does not advertise RFC 6851 MOVE for "${folderPath}"; refusing destructive COPY+STORE+EXPUNGE fallback`,
    );
    this.name = "ImapMoveUnsupportedError";
  }
}

export class ImapIdleDroppedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ImapIdleDroppedError";
  }
}

const GMAIL_FORBIDDEN_AGGREGATE_FOLDERS = new Set([
  "[gmail]/all mail",
  "[google mail]/all mail",
]);

export function assertGmailFolderAllowed(
  account: Pick<AccountConnectionConfig, "provider">,
  folderPath: string,
): void {
  if (account.provider !== "gmail") {
    return;
  }
  const normalized = folderPath.trim().toLowerCase();
  if (GMAIL_FORBIDDEN_AGGREGATE_FOLDERS.has(normalized)) {
    throw new GmailFolderGuardError(folderPath);
  }
}

/** Formats an RFC 7628 / Google / Microsoft XOAUTH2 SASL payload. */
export function buildXoauth2SaslPayload(
  username: string,
  accessToken: string,
): string {
  const raw = `user=${username}\u{1}auth=Bearer ${accessToken}\u{1}\u{1}`;
  return Buffer.from(raw, "utf8").toString("base64");
}

export type SelectedMailboxState = {
  readonly uidValidity: bigint;
  readonly highestModSeq: bigint | null;
  readonly exists: number;
  readonly supportsCondstore: boolean;
  readonly supportsMove: boolean;
};

export type ImapFetchParams = {
  readonly folderPath: string;
  readonly sinceUid: number;
  readonly sinceModSeq: bigint | null;
};

/**
 * Injectable IMAP session driver.
 * Intentionally omits any delete or expunge primitives.
 */
export type ImapSessionDriver = {
  readonly listMailboxes: () => Promise<readonly FolderInfo[]>;
  readonly selectMailbox: (folderPath: string) => Promise<SelectedMailboxState>;
  readonly fetchSince: (
    params: ImapFetchParams,
  ) => Promise<readonly RawTransportMessage[]>;
  readonly idle: (
    folderPath: string,
    onNotification: (reason: "exists" | "modseq") => void,
    signal: AbortSignal,
  ) => Promise<void>;
  readonly createMailbox: (folderPath: string) => Promise<void>;
  readonly moveUid: (
    sourceFolder: string,
    uid: number,
    targetFolder: string,
  ) => Promise<{ readonly newUid: number | null }>;
  readonly disconnect: () => Promise<void>;
};

export type ImapConnector = (
  account: AccountConnectionConfig,
) => Promise<ImapSessionDriver>;

export type ImapIdleTransportOptions = {
  readonly connect: ImapConnector;
  readonly shortPollIntervalMs?: number;
  readonly sleep?: (ms: number, signal: AbortSignal) => Promise<boolean>;
};

function maxBigInt(a: bigint | null, b: bigint | null): bigint | null {
  if (a === null) return b;
  if (b === null) return a;
  return b > a ? b : a;
}

function computeNextCursor(
  cursor: FolderSyncCursor,
  selected: SelectedMailboxState,
  messages: readonly RawTransportMessage[],
  uidValidityReset: boolean,
): FolderSyncCursor {
  let maxUid = uidValidityReset ? 0 : cursor.lastSeenUid;
  let maxModSeq = uidValidityReset
    ? selected.highestModSeq
    : maxBigInt(cursor.highestModSeq, selected.highestModSeq);

  for (const message of messages) {
    if (message.uid > maxUid) {
      maxUid = message.uid;
    }
    if (message.modSeq !== undefined) {
      maxModSeq = maxBigInt(maxModSeq, message.modSeq);
    }
  }

  return {
    folderPath: cursor.folderPath,
    uidValidity: selected.uidValidity,
    highestModSeq: selected.supportsCondstore ? maxModSeq : null,
    lastSeenUid: maxUid,
  };
}

/**
 * IMAP IDLE + CONDSTORE + RFC 6851 MOVE transport.
 *
 * - Supports `app_password` and `xoauth2`.
 * - Detects `UIDVALIDITY` rollovers and resets folder cursors cleanly.
 * - Uses `CONDSTORE` / `HIGHESTMODSEQ` when advertised by the server.
 * - Falls back automatically to short-polling if a provider (e.g. Outlook/Live) drops `IDLE`.
 * - Enforces Gmail `INBOX` guard rejecting `[Gmail]/All Mail`.
 * - Strictly move-only (RFC 6851 `MOVE`); no `deleteMessage` or `expunge`.
 */
export class ImapIdleTransport implements MailboxTransport {
  readonly transportKey = "imap_idle" as const;
  private readonly connect: ImapConnector;
  private readonly shortPollIntervalMs: number;
  private readonly sleep: (ms: number, signal: AbortSignal) => Promise<boolean>;

  constructor(options: ImapIdleTransportOptions) {
    this.connect = options.connect;
    this.shortPollIntervalMs = options.shortPollIntervalMs ?? 15_000;
    this.sleep = options.sleep ?? sleepAbortable;
  }

  async listFolders(
    account: AccountConnectionConfig,
  ): Promise<readonly FolderInfo[]> {
    const session = await this.connect(account);
    try {
      const folders = await session.listMailboxes();
      if (account.provider === "gmail") {
        return folders.filter(
          (folder) =>
            !GMAIL_FORBIDDEN_AGGREGATE_FOLDERS.has(
              folder.path.trim().toLowerCase(),
            ),
        );
      }
      return folders;
    } finally {
      await session.disconnect();
    }
  }

  async fetchDelta(
    account: AccountConnectionConfig,
    cursor: FolderSyncCursor,
  ): Promise<FetchDeltaResult> {
    assertGmailFolderAllowed(account, cursor.folderPath);

    const session = await this.connect(account);
    try {
      const selected = await session.selectMailbox(cursor.folderPath);
      const uidValidityReset =
        cursor.uidValidity !== null &&
        cursor.uidValidity !== selected.uidValidity;

      const effectiveLastSeenUid = uidValidityReset ? 0 : cursor.lastSeenUid;
      const effectiveModSeq =
        !uidValidityReset && selected.supportsCondstore
          ? cursor.highestModSeq
          : null;

      const messages = await session.fetchSince({
        folderPath: cursor.folderPath,
        sinceUid: effectiveLastSeenUid,
        sinceModSeq: effectiveModSeq,
      });

      return {
        uidValidityReset,
        messages,
        cursor: computeNextCursor(cursor, selected, messages, uidValidityReset),
      };
    } finally {
      await session.disconnect();
    }
  }

  async startIdle(
    account: AccountConnectionConfig,
    folderPath: string,
    onEvent: (event: IdleEvent) => void | Promise<void>,
  ): Promise<IdleHandle> {
    assertGmailFolderAllowed(account, folderPath);

    const abortController = new AbortController();
    let mode: "idle" | "short_poll" = "idle";
    let pollingActive = false;
    let activeSession: ImapSessionDriver | undefined;
    let pollTask: Promise<void> | undefined;
    let idleTask: Promise<void> | undefined;
    let pendingEvent: Promise<void> | undefined;

    const startShortPollFallback = () => {
      if (pollingActive || abortController.signal.aborted) {
        return;
      }
      pollingActive = true;
      mode = "short_poll";
      pollTask = (async () => {
        try {
          while (
            await this.sleep(this.shortPollIntervalMs, abortController.signal)
          ) {
            await onEvent({ folderPath, reason: "poll" });
          }
        } catch (error) {
          logger.warn("imap_short_poll_loop_failed", { folderPath, error });
        }
      })();
    };

    try {
      activeSession = await this.connect(account);
      await activeSession.selectMailbox(folderPath);

      const session = activeSession;
      idleTask = (async () => {
        try {
          await session.idle(
            folderPath,
            (reason) => {
              if (!abortController.signal.aborted) {
                pendingEvent = (async () => {
                  try {
                    await onEvent({ folderPath, reason });
                  } catch (error) {
                    logger.warn("imap_idle_event_handler_failed", {
                      folderPath,
                      reason,
                      error,
                    });
                  }
                })();
              }
            },
            abortController.signal,
          );
          if (!abortController.signal.aborted) {
            // IDLE ended unexpectedly without abort -> fall back to short polling.
            startShortPollFallback();
          }
        } catch {
          if (!abortController.signal.aborted) {
            startShortPollFallback();
          }
        }
      })();
    } catch {
      startShortPollFallback();
    }

    return {
      getMode: () => mode,
      stop: async () => {
        abortController.abort();
        if (activeSession !== undefined) {
          await activeSession.disconnect();
          activeSession = undefined;
        }
        await Promise.all([idleTask, pollTask, pendingEvent]);
      },
    };
  }

  async ensureFolder(
    account: AccountConnectionConfig,
    folderPath: string,
  ): Promise<void> {
    assertGmailFolderAllowed(account, folderPath);

    const session = await this.connect(account);
    try {
      const existing = await session.listMailboxes();
      const normalized = folderPath.trim().toLowerCase();
      const found = existing.some(
        (folder) => folder.path.trim().toLowerCase() === normalized,
      );
      if (!found) {
        await session.createMailbox(folderPath);
      }
    } finally {
      await session.disconnect();
    }
  }

  async moveMessage(
    account: AccountConnectionConfig,
    request: MoveMessageRequest,
  ): Promise<MoveMessageResult> {
    assertGmailFolderAllowed(account, request.sourceFolder);
    assertGmailFolderAllowed(account, request.targetFolder);

    const session = await this.connect(account);
    try {
      const selected = await session.selectMailbox(request.sourceFolder);
      if (!selected.supportsMove) {
        throw new ImapMoveUnsupportedError(request.sourceFolder);
      }

      const existing = await session.listMailboxes();
      const normalizedTarget = request.targetFolder.trim().toLowerCase();
      if (
        !existing.some(
          (folder) => folder.path.trim().toLowerCase() === normalizedTarget,
        )
      ) {
        await session.createMailbox(request.targetFolder);
      }

      const moved = await session.moveUid(
        request.sourceFolder,
        request.currentUid,
        request.targetFolder,
      );

      return {
        previousFolder: request.sourceFolder,
        targetFolder: request.targetFolder,
        newUid: moved.newUid,
      };
    } finally {
      await session.disconnect();
    }
  }
}
