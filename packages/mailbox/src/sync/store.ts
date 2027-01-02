import type {
  FolderSyncCursor,
  FolderWatchMode,
  NormalizedEmailMessage,
} from "@shepherdjerred/mailbox/transport/types.ts";
import {
  extractEnvelopeFields,
  type MailboxAccountRecord,
  type MailboxActionLogRecord,
  type MailboxEventRecord,
  type MailboxFolderRecord,
  type MailboxMessageDetail,
  type MailboxMessageRecord,
  type MailboxStore,
} from "./store-types.ts";

export class InMemoryMailboxStore implements MailboxStore {
  private readonly accounts = new Map<string, MailboxAccountRecord>();
  private readonly folders = new Map<string, MailboxFolderRecord>();
  private readonly messages = new Map<string, MailboxMessageDetail>();
  private readonly events: MailboxEventRecord[] = [];
  private readonly actionLogs = new Map<string, MailboxActionLogRecord>();
  private nextEventSeq = 1n;

  seedAccount(account: MailboxAccountRecord): void {
    this.accounts.set(account.id, account);
  }

  listAccounts(): Promise<readonly MailboxAccountRecord[]> {
    return Promise.resolve([...this.accounts.values()]);
  }

  getAccount(accountId: string): Promise<MailboxAccountRecord | undefined> {
    return Promise.resolve(this.accounts.get(accountId));
  }

  listFolders(accountId?: string): Promise<readonly MailboxFolderRecord[]> {
    const all = [...this.folders.values()];
    const filtered =
      accountId === undefined
        ? all
        : all.filter((f) => f.accountId === accountId);
    filtered.sort((a, b) => a.folderPath.localeCompare(b.folderPath));
    return Promise.resolve(filtered);
  }

  getOrCreateFolder(
    accountId: string,
    folderPath: string,
    watchMode: FolderWatchMode = "idle",
  ): Promise<MailboxFolderRecord> {
    for (const folder of this.folders.values()) {
      if (folder.accountId === accountId && folder.folderPath === folderPath) {
        return Promise.resolve(folder);
      }
    }
    const created: MailboxFolderRecord = {
      id: crypto.randomUUID(),
      accountId,
      folderPath,
      watchMode,
      uidValidity: null,
      highestModSeq: null,
      lastSeenUid: 0,
      deltaLink: null,
    };
    this.folders.set(created.id, created);
    return Promise.resolve(created);
  }

  updateFolderCursor(
    folderId: string,
    cursor: FolderSyncCursor,
  ): Promise<MailboxFolderRecord> {
    const existing = this.folders.get(folderId);
    if (existing === undefined) {
      return Promise.reject(new Error(`MailboxFolder ${folderId} not found`));
    }
    const updated: MailboxFolderRecord = {
      ...existing,
      uidValidity: cursor.uidValidity,
      highestModSeq: cursor.highestModSeq,
      lastSeenUid: cursor.lastSeenUid,
      ...(cursor.deltaLink === undefined
        ? {}
        : { deltaLink: cursor.deltaLink }),
    };
    this.folders.set(folderId, updated);
    return Promise.resolve(updated);
  }

  findMessageByStableKey(
    accountId: string,
    stableKey: string,
  ): Promise<MailboxMessageRecord | undefined> {
    for (const msg of this.messages.values()) {
      if (msg.accountId === accountId && msg.stableKey === stableKey) {
        return Promise.resolve(msg);
      }
    }
    return Promise.resolve(undefined);
  }

  getMessage(messageId: string): Promise<MailboxMessageDetail | undefined> {
    return Promise.resolve(this.messages.get(messageId));
  }

  listMessages(params: {
    readonly accountId?: string | undefined;
    readonly folderPath?: string | undefined;
    readonly limit?: number | undefined;
  }): Promise<readonly MailboxMessageRecord[]> {
    let items = [...this.messages.values()];
    if (params.accountId !== undefined) {
      items = items.filter((m) => m.accountId === params.accountId);
    }
    if (params.folderPath !== undefined) {
      items = items.filter((m) => m.folderPath === params.folderPath);
    }
    items.sort((a, b) => Number(b.eventSeq - a.eventSeq));
    if (params.limit !== undefined) {
      items = items.slice(0, params.limit);
    }
    return Promise.resolve(items);
  }

  insertMessageWithEvent(params: {
    readonly accountId: string;
    readonly folderId: string;
    readonly folderPath: string;
    readonly currentUid: number;
    readonly providerMessageId?: string | null | undefined;
    readonly s3RawKey: string;
    readonly rawBody: string | null;
    readonly parsed: NormalizedEmailMessage;
  }): Promise<{
    readonly message: MailboxMessageRecord;
    readonly event: MailboxEventRecord;
  }> {
    const eventSeq = this.nextEventSeq;
    this.nextEventSeq += 1n;

    const message: MailboxMessageDetail = {
      id: crypto.randomUUID(),
      accountId: params.accountId,
      stableKey: params.parsed.stableKey,
      folderId: params.folderId,
      folderPath: params.folderPath,
      currentUid: params.currentUid,
      providerMessageId: params.providerMessageId ?? null,
      s3RawKey: params.s3RawKey,
      toAddresses: [...params.parsed.toAddresses],
      xSpamHeadersJson: params.parsed.xSpamHeaders,
      ...extractEnvelopeFields(params.parsed),
      rawBody: params.rawBody,
      eventSeq,
    };

    const event: MailboxEventRecord = {
      eventSeq,
      kind: "message.arrived",
      accountId: params.accountId,
      messageId: message.id,
      fromFolderPath: null,
      toFolderPath: params.folderPath,
      createdAt: new Date(),
    };

    this.messages.set(message.id, message);
    this.events.push(event);
    return Promise.resolve({ message, event });
  }

  moveMessageWithEvent(params: {
    readonly messageId: string;
    readonly targetFolderId: string;
    readonly targetFolderPath: string;
    readonly newUid: number;
    readonly newProviderMessageId?: string | null | undefined;
  }): Promise<{
    readonly message: MailboxMessageRecord;
    readonly event: MailboxEventRecord;
  }> {
    const existing = this.messages.get(params.messageId);
    if (existing === undefined) {
      return Promise.reject(
        new Error(`MailboxMessage ${params.messageId} not found`),
      );
    }

    const eventSeq = this.nextEventSeq;
    this.nextEventSeq += 1n;

    const updated: MailboxMessageDetail = {
      ...existing,
      folderId: params.targetFolderId,
      folderPath: params.targetFolderPath,
      currentUid: params.newUid,
      ...(params.newProviderMessageId === undefined
        ? {}
        : { providerMessageId: params.newProviderMessageId }),
      eventSeq,
    };

    const event: MailboxEventRecord = {
      eventSeq,
      kind: "message.moved",
      accountId: existing.accountId,
      messageId: existing.id,
      fromFolderPath: existing.folderPath,
      toFolderPath: params.targetFolderPath,
      createdAt: new Date(),
    };

    this.messages.set(updated.id, updated);
    this.events.push(event);
    return Promise.resolve({ message: updated, event });
  }

  updateMessageProviderId(
    messageId: string,
    providerMessageId: string,
  ): Promise<void> {
    const existing = this.messages.get(messageId);
    if (existing !== undefined) {
      this.messages.set(messageId, { ...existing, providerMessageId });
    }
    return Promise.resolve();
  }

  listEventsSince(
    sinceEventSeq: bigint,
    limit = 100,
  ): Promise<readonly MailboxEventRecord[]> {
    return Promise.resolve(
      this.events.filter((e) => e.eventSeq > sinceEventSeq).slice(0, limit),
    );
  }

  findActionLogByIdempotencyKey(
    idempotencyKey: string,
  ): Promise<MailboxActionLogRecord | undefined> {
    return Promise.resolve(this.actionLogs.get(idempotencyKey));
  }

  createActionLog(
    entry: Omit<MailboxActionLogRecord, "id" | "appliedAt">,
  ): Promise<MailboxActionLogRecord> {
    const existing = this.actionLogs.get(entry.idempotencyKey);
    if (existing !== undefined) {
      return Promise.resolve(existing);
    }
    const created: MailboxActionLogRecord = {
      ...entry,
      id: crypto.randomUUID(),
      appliedAt: new Date(),
    };
    this.actionLogs.set(entry.idempotencyKey, created);
    return Promise.resolve(created);
  }

  listActionLogs(params?: {
    readonly accountId?: string | undefined;
    readonly limit?: number | undefined;
  }): Promise<readonly MailboxActionLogRecord[]> {
    let logs = [...this.actionLogs.values()];
    if (params?.accountId !== undefined) {
      logs = logs.filter((l) => l.accountId === params.accountId);
    }
    logs.sort((a, b) => b.appliedAt.getTime() - a.appliedAt.getTime());
    if (params?.limit !== undefined) {
      logs = logs.slice(0, params.limit);
    }
    return Promise.resolve(logs);
  }
}
