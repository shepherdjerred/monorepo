import { z } from "zod";
import type { IncomingEmail } from "@shepherdjerred/antispam/engine/types.ts";

const BigIntLikeSchema = z
  .union([z.bigint(), z.number().int(), z.string().regex(/^-?\d+$/u)])
  .transform(BigInt);

export const MailboxAccountSchema = z.object({
  id: z.string().min(1),
  emailAddress: z.string().min(1),
  provider: z.string().min(1),
  status: z.string().optional(),
  createdAt: z.string().optional(),
});
export type MailboxAccount = z.infer<typeof MailboxAccountSchema>;

export const MailboxEventSchema = z
  .object({
    eventSeq: BigIntLikeSchema,
    type: z.string().min(1).optional(),
    kind: z.string().min(1).optional(),
    accountId: z.string().min(1),
    messageId: z.string().nullable().optional(),
    folderPath: z.string().nullable().optional(),
    fromFolderPath: z.string().nullable().optional(),
    toFolderPath: z.string().nullable().optional(),
    occurredAt: z.string().optional(),
    createdAt: z.string().optional(),
    payload: z.record(z.string(), z.unknown()).optional(),
  })
  .refine(
    (value) => value.type !== undefined || value.kind !== undefined,
    "MailboxEvent requires type or kind",
  )
  .transform(({ kind, createdAt, ...rest }) => ({
    ...rest,
    type: rest.type ?? kind ?? "",
    ...(createdAt !== undefined && rest.occurredAt === undefined
      ? { occurredAt: createdAt }
      : {}),
  }));
export type MailboxEvent = z.infer<typeof MailboxEventSchema>;

const SpamHeadersFieldSchema = z
  .union([
    z.string(),
    z
      .record(z.string(), z.unknown())
      .transform((value) => JSON.stringify(value)),
  ])
  .nullable()
  .optional();

export const MailboxMessageSchema = z.object({
  id: z.string().min(1),
  accountId: z.string().min(1),
  folderPath: z.string().default("INBOX"),
  subject: z.string().default(""),
  fromAddress: z.string().default(""),
  toAddresses: z.array(z.string()).default([]),
  receivedAt: z.string().default(() => new Date().toISOString()),
  excerptText: z.string().nullable().optional(),
  replyTo: z.string().nullable().optional(),
  returnPath: z.string().nullable().optional(),
  deliveredTo: z.string().nullable().optional(),
  stableKey: z.string().nullable().optional(),
  inReplyTo: z.string().nullable().optional(),
  referencesHeader: z.string().nullable().optional(),
  authenticationResults: z.string().nullable().optional(),
  listUnsubscribe: z.string().nullable().optional(),
  listId: z.string().nullable().optional(),
  xSpamHeadersJson: SpamHeadersFieldSchema,
  s3RawKey: z.string().nullable().optional(),
  contentSha256: z.string().nullable().optional(),
  eventSeq: BigIntLikeSchema.default(0n),
});
export type MailboxMessage = z.infer<typeof MailboxMessageSchema>;

export const TrpcErrorEnvelopeSchema = z.object({
  error: z.object({
    message: z.string(),
    data: z
      .object({
        code: z.string().optional(),
        httpStatus: z.number().optional(),
      })
      .optional(),
  }),
});

export const TrpcSuccessEnvelopeSchema = z.object({
  result: z.object({ data: z.unknown() }),
});

export const MoveMessageResponseSchema = z.union([
  z.object({ actionId: z.string().min(1) }),
  z
    .object({ id: z.string().min(1) })
    .transform((value) => ({ actionId: value.id })),
  z
    .object({ actionLog: z.object({ id: z.string().min(1) }) })
    .transform((value) => ({ actionId: value.actionLog.id })),
]);

export const AccountsListSchema = z.union([
  z.array(MailboxAccountSchema),
  z
    .object({ accounts: z.array(MailboxAccountSchema) })
    .transform((v) => v.accounts),
  z.object({ items: z.array(MailboxAccountSchema) }).transform((v) => v.items),
]);
export const EventsListSchema = z.union([
  z.array(MailboxEventSchema),
  z.object({ events: z.array(MailboxEventSchema) }).transform((v) => v.events),
  z.object({ items: z.array(MailboxEventSchema) }).transform((v) => v.items),
]);
export const MessagesListSchema = z.union([
  z.array(MailboxMessageSchema),
  z
    .object({ messages: z.array(MailboxMessageSchema) })
    .transform((v) => v.messages),
  z.object({ items: z.array(MailboxMessageSchema) }).transform((v) => v.items),
]);

export function toIncomingEmail(
  message: MailboxMessage,
  eventSeq?: bigint,
): IncomingEmail {
  return {
    id: message.id,
    accountId: message.accountId,
    folderPath: message.folderPath,
    subject: message.subject,
    fromAddress: message.fromAddress,
    toAddresses: message.toAddresses,
    receivedAt: message.receivedAt,
    excerptText: message.excerptText ?? null,
    replyTo: message.replyTo ?? null,
    returnPath: message.returnPath ?? null,
    deliveredTo: message.deliveredTo ?? null,
    inReplyTo: message.inReplyTo ?? null,
    referencesHeader: message.referencesHeader ?? null,
    authenticationResults: message.authenticationResults ?? null,
    listUnsubscribe: message.listUnsubscribe ?? null,
    listId: message.listId ?? null,
    xSpamHeadersJson: message.xSpamHeadersJson ?? null,
    contentSha256: message.contentSha256 ?? null,
    eventSeq: eventSeq ?? message.eventSeq,
  };
}
