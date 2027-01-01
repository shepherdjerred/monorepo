import type {
  EmailEnvelopeFields,
  FolderSyncCursor,
  FolderWatchMode,
  MailboxAuthMode,
  MailboxProvider,
  MailboxTransportKey,
  NormalizedEmailMessage,
} from "@shepherdjerred/mailbox/transport/types.ts";

export type MailboxAccountRecord = {
  readonly id: string;
  readonly provider: MailboxProvider;
  readonly emailAddress: string;
  readonly imapHost: string;
  readonly imapPort: number;
  readonly authMode: MailboxAuthMode;
  readonly transportKey: MailboxTransportKey;
  readonly status: string;
  readonly lastError: string | null;
};

export type MailboxFolderRecord = {
  readonly id: string;
  readonly accountId: string;
  readonly folderPath: string;
  readonly watchMode: FolderWatchMode;
  readonly uidValidity: bigint | null;
  readonly highestModSeq: bigint | null;
  readonly lastSeenUid: number;
  readonly deltaLink?: string | null | undefined;
};

export type MailboxMessageRecord = EmailEnvelopeFields & {
  readonly id: string;
  readonly accountId: string;
  readonly stableKey: string;
  readonly folderId: string;
  readonly folderPath: string;
  readonly currentUid: number;
  readonly providerMessageId?: string | null | undefined;
  readonly s3RawKey: string;
  readonly toAddresses: readonly string[];
  readonly xSpamHeadersJson: Readonly<Record<string, readonly string[]>>;
  readonly eventSeq: bigint;
};

/** A message with its full text, which is null unless it is finance mail. */
export type MailboxMessageDetail = MailboxMessageRecord & {
  readonly rawBody: string | null;
};

export type MailboxEventKind = "message.arrived" | "message.moved";

export type MailboxEventRecord = {
  readonly eventSeq: bigint;
  readonly kind: MailboxEventKind;
  readonly accountId: string;
  readonly messageId: string;
  readonly fromFolderPath: string | null;
  readonly toFolderPath: string;
  readonly createdAt: Date;
};

export type UndoMoveAction = {
  readonly type: "move";
  readonly accountId: string;
  readonly messageId: string;
  readonly targetFolder: string;
};

export type MailboxActionLogRecord = {
  readonly id: string;
  readonly idempotencyKey: string;
  readonly accountId: string;
  readonly messageId: string;
  readonly previousFolder: string;
  readonly targetFolder: string;
  readonly reason: string;
  readonly undoAction: UndoMoveAction;
  readonly actorConsumerId: string;
  readonly appliedAt: Date;
};

export type MoveExecutor = (params: {
  readonly idempotencyKey: string;
  readonly accountId: string;
  readonly messageId: string;
  readonly targetFolder: string;
  readonly reason: string;
  readonly actorConsumerId: string;
}) => Promise<{
  readonly deduplicated: boolean;
  readonly actionLog: MailboxActionLogRecord;
}>;

export type MarkAsSpamExecutor = (params: {
  readonly idempotencyKey: string;
  readonly accountId: string;
  readonly messageId: string;
  readonly reason: string;
  readonly actorConsumerId: string;
}) => Promise<{
  readonly deduplicated: boolean;
  readonly actionLog: MailboxActionLogRecord;
}>;

export type RawEmailObjectStore = {
  readonly putRawEmail: (key: string, bytes: Uint8Array) => Promise<void>;
  readonly getRawEmail: (key: string) => Promise<Uint8Array | undefined>;
};

export class InMemoryRawEmailObjectStore implements RawEmailObjectStore {
  readonly objects = new Map<string, Uint8Array>();
  putCount = 0;

  putRawEmail(key: string, bytes: Uint8Array): Promise<void> {
    this.objects.set(key, new Uint8Array(bytes));
    this.putCount += 1;
    return Promise.resolve();
  }

  getRawEmail(key: string): Promise<Uint8Array | undefined> {
    return Promise.resolve(this.objects.get(key));
  }
}

export type MailboxStore = {
  readonly listAccounts: () => Promise<readonly MailboxAccountRecord[]>;
  readonly getAccount: (
    accountId: string,
  ) => Promise<MailboxAccountRecord | undefined>;
  readonly listFolders: (
    accountId?: string,
  ) => Promise<readonly MailboxFolderRecord[]>;
  readonly getOrCreateFolder: (
    accountId: string,
    folderPath: string,
    watchMode?: FolderWatchMode,
  ) => Promise<MailboxFolderRecord>;
  readonly updateFolderCursor: (
    folderId: string,
    cursor: FolderSyncCursor,
  ) => Promise<MailboxFolderRecord>;
  readonly findMessageByStableKey: (
    accountId: string,
    stableKey: string,
  ) => Promise<MailboxMessageRecord | undefined>;
  readonly getMessage: (
    messageId: string,
  ) => Promise<MailboxMessageDetail | undefined>;
  readonly listMessages: (params: {
    readonly accountId?: string | undefined;
    readonly folderPath?: string | undefined;
    readonly limit?: number | undefined;
  }) => Promise<readonly MailboxMessageRecord[]>;
  readonly insertMessageWithEvent: (params: {
    readonly accountId: string;
    readonly folderId: string;
    readonly folderPath: string;
    readonly currentUid: number;
    readonly providerMessageId?: string | null | undefined;
    readonly s3RawKey: string;
    readonly rawBody: string | null;
    readonly parsed: NormalizedEmailMessage;
  }) => Promise<{
    readonly message: MailboxMessageRecord;
    readonly event: MailboxEventRecord;
  }>;
  readonly moveMessageWithEvent: (params: {
    readonly messageId: string;
    readonly targetFolderId: string;
    readonly targetFolderPath: string;
    readonly newUid: number;
    readonly newProviderMessageId?: string | null | undefined;
  }) => Promise<{
    readonly message: MailboxMessageRecord;
    readonly event: MailboxEventRecord;
  }>;
  readonly updateMessageProviderId?: (
    messageId: string,
    providerMessageId: string,
  ) => Promise<void>;
  readonly listEventsSince: (
    sinceEventSeq: bigint,
    limit?: number,
  ) => Promise<readonly MailboxEventRecord[]>;
  readonly findActionLogByIdempotencyKey: (
    idempotencyKey: string,
  ) => Promise<MailboxActionLogRecord | undefined>;
  readonly createActionLog: (
    entry: Omit<MailboxActionLogRecord, "id" | "appliedAt">,
  ) => Promise<MailboxActionLogRecord>;
  readonly listActionLogs: (params?: {
    readonly accountId?: string | undefined;
    readonly limit?: number | undefined;
  }) => Promise<readonly MailboxActionLogRecord[]>;
};

export type EventListener = (event: MailboxEventRecord) => void;

export type EventHub = {
  readonly publish: (event: MailboxEventRecord) => Promise<void>;
  readonly subscribe: (listener: EventListener) => () => void;
};

/**
 * In-process event push hub with optional PostgreSQL `LISTEN/NOTIFY` bridge.
 */
export class InProcessEventHub implements EventHub {
  private readonly listeners = new Set<EventListener>();
  private readonly onNotify:
    | ((event: MailboxEventRecord) => Promise<void>)
    | undefined;

  constructor(options?: {
    readonly onNotify?:
      | ((event: MailboxEventRecord) => Promise<void>)
      | undefined;
  }) {
    this.onNotify = options?.onNotify;
  }

  async publish(event: MailboxEventRecord): Promise<void> {
    for (const listener of this.listeners) {
      listener(event);
    }
    if (this.onNotify !== undefined) {
      await this.onNotify(event);
    }
  }

  subscribe(listener: EventListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }
}

export function extractEnvelopeFields(
  parsed: NormalizedEmailMessage,
): EmailEnvelopeFields {
  return {
    subject: parsed.subject,
    fromAddress: parsed.fromAddress,
    receivedAt: parsed.receivedAt,
    excerptText: parsed.excerptText,
    replyTo: parsed.replyTo,
    returnPath: parsed.returnPath,
    deliveredTo: parsed.deliveredTo,
    inReplyTo: parsed.inReplyTo,
    referencesHeader: parsed.referencesHeader,
    authenticationResults: parsed.authenticationResults,
    listUnsubscribe: parsed.listUnsubscribe,
    listId: parsed.listId,
    contentSha256: parsed.contentSha256,
  };
}
