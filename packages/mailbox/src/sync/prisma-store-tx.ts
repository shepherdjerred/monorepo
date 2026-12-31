import {
  mapEvent,
  mapMessage,
  serializeSpamHeaders,
  type MailboxMessageWithFolder,
  type MailboxPrismaTx,
  type UpsertMailboxMessageParams,
} from "./prisma-store-types.ts";
import {
  extractEnvelopeFields,
  type MailboxEventRecord,
  type MailboxMessageRecord,
} from "./store-types.ts";

export const FOLDER_INCLUDE = {
  folder: { select: { folderPath: true } },
} as const;

export async function createMessageWithArrivedEvent(
  tx: MailboxPrismaTx,
  params: UpsertMailboxMessageParams,
): Promise<{
  readonly message: MailboxMessageRecord;
  readonly event: MailboxEventRecord;
}> {
  const created = await tx.mailboxMessage.create({
    data: {
      accountId: params.accountId,
      stableKey: params.parsed.stableKey,
      folderId: params.folderId,
      currentUid: params.currentUid,
      providerMessageId: params.providerMessageId ?? null,
      s3RawKey: params.s3RawKey,
      toAddresses: [...params.parsed.toAddresses],
      xSpamHeadersJson: serializeSpamHeaders(params.parsed.xSpamHeaders),
      ...extractEnvelopeFields(params.parsed),
      rawBody: params.rawBody,
      eventSeq: 0n,
    },
    include: FOLDER_INCLUDE,
  });

  const eventRow = await tx.mailboxEvent.create({
    data: {
      kind: "message_arrived",
      accountId: params.accountId,
      messageId: created.id,
      fromFolderPath: null,
      toFolderPath: params.folderPath,
    },
  });

  const synced = await tx.mailboxMessage.update({
    where: { id: created.id },
    data: { eventSeq: eventRow.eventSeq },
    include: FOLDER_INCLUDE,
  });

  return { message: mapMessage(synced), event: mapEvent(eventRow) };
}

export async function moveExistingMessageInTx(
  tx: MailboxPrismaTx,
  existing: MailboxMessageWithFolder,
  target: {
    readonly targetFolderId: string;
    readonly targetFolderPath: string;
    readonly newUid: number;
    readonly newProviderMessageId?: string | null | undefined;
  },
): Promise<{
  readonly message: MailboxMessageRecord;
  readonly event: MailboxEventRecord;
}> {
  const eventRow = await tx.mailboxEvent.create({
    data: {
      kind: "message_moved",
      accountId: existing.accountId,
      messageId: existing.id,
      fromFolderPath: existing.folder.folderPath,
      toFolderPath: target.targetFolderPath,
    },
  });

  const updated = await tx.mailboxMessage.update({
    where: { id: existing.id },
    data: {
      folderId: target.targetFolderId,
      currentUid: target.newUid,
      ...(target.newProviderMessageId === undefined
        ? {}
        : { providerMessageId: target.newProviderMessageId }),
      eventSeq: eventRow.eventSeq,
    },
    include: FOLDER_INCLUDE,
  });

  return { message: mapMessage(updated), event: mapEvent(eventRow) };
}
