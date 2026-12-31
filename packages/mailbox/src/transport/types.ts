export type MailboxProvider =
  | "fastmail"
  | "gmail"
  | "outlook_live"
  | "outlook_m365";

export type MailboxAuthMode = "app_password" | "xoauth2";

export type MailboxTransportKey = "imap_idle" | "ms_graph";

export type FolderWatchMode = "idle" | "headers_only" | "rescue_poll";

export type WatchedFolderConfig = {
  readonly folderPath: string;
  readonly watchMode: FolderWatchMode;
};

export type AccountCredentials =
  | {
      readonly authMode: "app_password";
      readonly username: string;
      readonly password: string;
    }
  | {
      readonly authMode: "xoauth2";
      readonly username: string;
      readonly accessToken: string;
      readonly scopes?: readonly string[];
    };

export type AccountConnectionConfig = {
  readonly accountId: string;
  readonly provider: MailboxProvider;
  readonly emailAddress: string;
  readonly imapHost: string;
  readonly imapPort: number;
  readonly authMode: MailboxAuthMode;
  readonly transportKey: MailboxTransportKey;
  readonly credentials: AccountCredentials;
  readonly watchedFolders: readonly WatchedFolderConfig[];
};

export type FolderInfo = {
  readonly path: string;
  readonly delimiter: string;
  readonly specialUse?: string | undefined;
  /** False for a name that only holds other folders. */
  readonly selectable?: boolean | undefined;
  readonly uidValidity?: bigint | undefined;
  readonly highestModSeq?: bigint | undefined;
  readonly totalMessages?: number | undefined;
};

export type FolderSyncCursor = {
  readonly folderPath: string;
  readonly uidValidity: bigint | null;
  readonly highestModSeq: bigint | null;
  readonly lastSeenUid: number;
  readonly deltaLink?: string | null | undefined;
};

export type RawTransportMessage = {
  readonly uid: number;
  readonly modSeq?: bigint | undefined;
  readonly gmailMessageId?: string | undefined;
  readonly providerMessageId?: string | undefined;
  readonly folderPath: string;
  readonly rawBytes: Uint8Array;
  readonly receivedAt?: Date | undefined;
};

export type EmailEnvelopeFields = {
  readonly subject: string;
  readonly fromAddress: string;
  readonly receivedAt: Date;
  readonly excerptText: string;
  readonly replyTo: string | null;
  readonly returnPath: string | null;
  readonly deliveredTo: string | null;
  readonly inReplyTo: string | null;
  readonly referencesHeader: string | null;
  readonly authenticationResults: string | null;
  readonly listUnsubscribe: string | null;
  readonly listId: string | null;
  readonly contentSha256: string;
};

export type NormalizedEmailMessage = EmailEnvelopeFields & {
  readonly stableKey: string;
  readonly rfcMessageId: string | null;
  readonly gmailMessageId: string | null;
  readonly toAddresses: readonly string[];
  readonly xSpamHeaders: Readonly<Record<string, readonly string[]>>;
  /** Whole body as text, capped; stored only for finance mail. */
  readonly bodyText: string;
};

export type FetchDeltaResult = {
  readonly cursor: FolderSyncCursor;
  readonly uidValidityReset: boolean;
  readonly messages: readonly RawTransportMessage[];
};

export type MoveMessageRequest = {
  readonly accountId: string;
  readonly sourceFolder: string;
  readonly targetFolder: string;
  readonly currentUid: number;
  readonly providerMessageId?: string;
};

export type MarkAsSpamRequest = {
  readonly accountId: string;
  readonly sourceFolder: string;
  readonly targetFolder?: string;
  readonly currentUid: number;
  readonly providerMessageId?: string;
};

export type MoveMessageResult = {
  readonly previousFolder: string;
  readonly targetFolder: string;
  readonly newUid: number | null;
  readonly providerMessageId?: string;
};

export type IdleEvent = {
  readonly folderPath: string;
  readonly reason: "exists" | "modseq" | "poll";
};

export type IdleHandle = {
  readonly getMode: () => "idle" | "short_poll";
  readonly stop: () => Promise<void>;
};

/**
 * Swappable inbound mailbox transport port.
 *
 * By architectural contract this interface is strictly read + move-only:
 * it intentionally omits `deleteMessage` and `expunge`.
 */
export type MailboxTransport = {
  readonly transportKey: MailboxTransportKey;
  readonly listFolders: (
    account: AccountConnectionConfig,
  ) => Promise<readonly FolderInfo[]>;
  readonly fetchDelta: (
    account: AccountConnectionConfig,
    cursor: FolderSyncCursor,
  ) => Promise<FetchDeltaResult>;
  readonly startIdle: (
    account: AccountConnectionConfig,
    folderPath: string,
    onEvent: (event: IdleEvent) => void | Promise<void>,
  ) => Promise<IdleHandle>;
  readonly ensureFolder: (
    account: AccountConnectionConfig,
    folderPath: string,
  ) => Promise<void>;
  readonly moveMessage: (
    account: AccountConnectionConfig,
    request: MoveMessageRequest,
  ) => Promise<MoveMessageResult>;
  readonly markAsSpam?: (
    account: AccountConnectionConfig,
    request: MarkAsSpamRequest,
  ) => Promise<MoveMessageResult>;
};
