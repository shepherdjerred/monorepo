import { financeRawBody } from "@shepherdjerred/mailbox/finance/relevance.ts";
import { getNativeSpamFolder } from "@shepherdjerred/mailbox/transport/presets.ts";
import type {
  AccountConnectionConfig,
  FolderSyncCursor,
  FolderWatchMode,
  MailboxTransport,
} from "@shepherdjerred/mailbox/transport/types.ts";
import { parseRawEmail } from "./parse-email.ts";
import type {
  EventHub,
  MailboxActionLogRecord,
  MailboxEventRecord,
  MailboxStore,
  RawEmailObjectStore,
} from "./store-types.ts";

export type SyncFolderSummary = {
  readonly folderPath: string;
  readonly uidValidityReset: boolean;
  readonly arrivedCount: number;
  readonly movedCount: number;
  readonly skippedCount: number;
  readonly events: readonly MailboxEventRecord[];
  readonly cursor: FolderSyncCursor;
};

export type MoveMessageActionInput = {
  readonly idempotencyKey: string;
  readonly account: AccountConnectionConfig;
  readonly messageId: string;
  readonly targetFolder: string;
  readonly reason: string;
  readonly actorConsumerId: string;
};

export type MarkAsSpamActionInput = {
  readonly idempotencyKey: string;
  readonly account: AccountConnectionConfig;
  readonly messageId: string;
  readonly reason: string;
  readonly actorConsumerId: string;
};

export type MoveMessageActionResult = {
  readonly deduplicated: boolean;
  readonly actionLog: MailboxActionLogRecord;
  readonly event?: MailboxEventRecord;
};

export class MailboxSyncEngine {
  private readonly store: MailboxStore;
  private readonly objectStore: RawEmailObjectStore;
  private readonly eventHub: EventHub;

  constructor(deps: {
    readonly store: MailboxStore;
    readonly objectStore: RawEmailObjectStore;
    readonly eventHub: EventHub;
  }) {
    this.store = deps.store;
    this.objectStore = deps.objectStore;
    this.eventHub = deps.eventHub;
  }

  private async maybeBackfillProviderId(
    existing: {
      readonly id: string;
      readonly providerMessageId?: string | null | undefined;
    },
    providerMessageId: string | undefined,
  ): Promise<void> {
    if (
      providerMessageId !== undefined &&
      (existing.providerMessageId === null ||
        existing.providerMessageId === undefined) &&
      this.store.updateMessageProviderId !== undefined
    ) {
      await this.store.updateMessageProviderId(existing.id, providerMessageId);
    }
  }

  async syncFolder(
    account: AccountConnectionConfig,
    transport: MailboxTransport,
    folderPath: string,
    watchMode: FolderWatchMode = "idle",
  ): Promise<SyncFolderSummary> {
    const folder = await this.store.getOrCreateFolder(
      account.accountId,
      folderPath,
      watchMode,
    );

    const delta = await transport.fetchDelta(account, {
      folderPath: folder.folderPath,
      uidValidity: folder.uidValidity,
      highestModSeq: folder.highestModSeq,
      lastSeenUid: folder.lastSeenUid,
      deltaLink: folder.deltaLink ?? null,
    });

    let arrivedCount = 0;
    let movedCount = 0;
    let skippedCount = 0;
    const emittedEvents: MailboxEventRecord[] = [];

    for (const rawMessage of delta.messages) {
      const parsed = parseRawEmail(rawMessage.rawBytes, {
        gmailMessageId: rawMessage.gmailMessageId,
        fallbackReceivedAt: rawMessage.receivedAt,
      });

      const existing = await this.store.findMessageByStableKey(
        account.accountId,
        parsed.stableKey,
      );

      if (existing !== undefined) {
        if (
          existing.folderId === folder.id &&
          (existing.currentUid === rawMessage.uid ||
            account.transportKey === "ms_graph")
        ) {
          await this.maybeBackfillProviderId(
            existing,
            rawMessage.providerMessageId,
          );
          skippedCount += 1;
          continue;
        }
        // Cross-folder move: reuse existing S3 .eml key without re-uploading.
        const moved = await this.store.moveMessageWithEvent({
          messageId: existing.id,
          targetFolderId: folder.id,
          targetFolderPath: folder.folderPath,
          newUid: rawMessage.uid,
          newProviderMessageId:
            rawMessage.providerMessageId ?? existing.providerMessageId ?? null,
        });
        movedCount += 1;
        emittedEvents.push(moved.event);
        await this.eventHub.publish(moved.event);
        continue;
      }

      const s3RawKey = `mailbox/${account.accountId}/${parsed.contentSha256}.eml`;
      await this.objectStore.putRawEmail(s3RawKey, rawMessage.rawBytes);

      const inserted = await this.store.insertMessageWithEvent({
        accountId: account.accountId,
        folderId: folder.id,
        folderPath: folder.folderPath,
        currentUid: rawMessage.uid,
        providerMessageId: rawMessage.providerMessageId ?? null,
        s3RawKey,
        rawBody: financeRawBody(parsed, folder.folderPath),
        parsed,
      });
      arrivedCount += 1;
      emittedEvents.push(inserted.event);
      await this.eventHub.publish(inserted.event);
    }

    await this.store.updateFolderCursor(folder.id, delta.cursor);

    return {
      folderPath: folder.folderPath,
      uidValidityReset: delta.uidValidityReset,
      arrivedCount,
      movedCount,
      skippedCount,
      events: emittedEvents,
      cursor: delta.cursor,
    };
  }

  private async executeAuditedMove(
    input: {
      readonly idempotencyKey: string;
      readonly account: AccountConnectionConfig;
      readonly messageId: string;
      readonly reason: string;
      readonly actorConsumerId: string;
    },
    performMove: (params: {
      readonly previousFolder: string;
      readonly currentUid: number;
      readonly providerMessageId?: string;
    }) => Promise<{
      readonly targetFolder: string;
      readonly newUid: number | null;
      readonly providerMessageId?: string;
    }>,
  ): Promise<MoveMessageActionResult> {
    const existingLog = await this.store.findActionLogByIdempotencyKey(
      input.idempotencyKey,
    );
    if (existingLog !== undefined) {
      return { deduplicated: true, actionLog: existingLog };
    }

    const message = await this.store.getMessage(input.messageId);
    if (
      message === undefined ||
      message.accountId !== input.account.accountId
    ) {
      throw new Error(`Message ${input.messageId} not found in account`);
    }

    const previousFolder = message.folderPath;
    const movedResult = await performMove({
      previousFolder,
      currentUid: message.currentUid,
      ...(message.providerMessageId === null ||
      message.providerMessageId === undefined
        ? {}
        : { providerMessageId: message.providerMessageId }),
    });

    const targetFolderRecord = await this.store.getOrCreateFolder(
      input.account.accountId,
      movedResult.targetFolder,
    );
    const updated = await this.store.moveMessageWithEvent({
      messageId: message.id,
      targetFolderId: targetFolderRecord.id,
      targetFolderPath: targetFolderRecord.folderPath,
      newUid: movedResult.newUid ?? message.currentUid,
      newProviderMessageId:
        movedResult.providerMessageId ?? message.providerMessageId ?? null,
    });

    const actionLog = await this.store.createActionLog({
      idempotencyKey: input.idempotencyKey,
      accountId: input.account.accountId,
      messageId: message.id,
      previousFolder,
      targetFolder: movedResult.targetFolder,
      reason: input.reason,
      undoAction: {
        type: "move",
        accountId: input.account.accountId,
        messageId: message.id,
        targetFolder: previousFolder,
      },
      actorConsumerId: input.actorConsumerId,
    });

    await this.eventHub.publish(updated.event);
    return { deduplicated: false, actionLog, event: updated.event };
  }

  async moveMessageWithAudit(
    transport: MailboxTransport,
    input: MoveMessageActionInput,
  ): Promise<MoveMessageActionResult> {
    return this.executeAuditedMove(input, async (ctx) => {
      await transport.ensureFolder(input.account, input.targetFolder);
      return transport.moveMessage(input.account, {
        accountId: input.account.accountId,
        sourceFolder: ctx.previousFolder,
        targetFolder: input.targetFolder,
        currentUid: ctx.currentUid,
        ...(ctx.providerMessageId === undefined
          ? {}
          : { providerMessageId: ctx.providerMessageId }),
      });
    });
  }

  async markAsSpamWithAudit(
    transport: MailboxTransport,
    input: MarkAsSpamActionInput,
  ): Promise<MoveMessageActionResult> {
    const targetFolder = getNativeSpamFolder(input.account.provider);
    return this.executeAuditedMove(input, async (ctx) => {
      const req = {
        accountId: input.account.accountId,
        sourceFolder: ctx.previousFolder,
        targetFolder,
        currentUid: ctx.currentUid,
        ...(ctx.providerMessageId === undefined
          ? {}
          : { providerMessageId: ctx.providerMessageId }),
      };
      if (transport.markAsSpam === undefined) {
        await transport.ensureFolder(input.account, targetFolder);
        return transport.moveMessage(input.account, req);
      }
      return transport.markAsSpam(input.account, req);
    });
  }
}
