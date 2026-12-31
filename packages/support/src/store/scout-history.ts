import type { PrismaClient } from "#prisma/client.ts";
import {
  caseId,
  DeliveryStateSchema,
  StateSchema,
  type Environment,
} from "@shepherdjerred/ops-model/support/contract.ts";
import {
  ScoutContextSchema,
  ScoutSourceSchema,
  type ScoutConversationSchema,
  type ScoutEraseSchema,
  type ScoutMarkReadSchema,
  type ScoutRequesterScopeSchema,
} from "@shepherdjerred/ops-model/support/scout.ts";
import { z } from "zod";
import { deleteLockedCase, lockCase, SupportStoreError } from "./primitives.ts";
import { lockScoutSenderPolicy } from "./scout-sender-policy.ts";

const pageSize = 50;
const visibleKinds = ["inbound", "reply"];
const MessageKindSchema = z.enum(["inbound", "reply"]);
const MessageDetailsSchema = z.object({
  source: ScoutSourceSchema,
  context: ScoutContextSchema,
});
const HistoricDeliverySchema = z.enum(["SENT", "FAILED", "DM_DISABLED"]);

const LegacyMetadataSchema = z.object({
  messages: z.array(
    MessageDetailsSchema.extend({
      id: z.int().positive(),
      sequence: z.int().positive(),
      deliveryStatus: HistoricDeliverySchema.nullable(),
    }),
  ),
});

const deliveryStatuses = {
  pending: "QUEUED",
  sending: "SENDING",
  delivered: "SENT",
  failed: "FAILED",
  unknown: "SENDING",
} as const;

function whereConversation(environment: Environment, requesterId: string) {
  return {
    product_environment_channel_conversationId: {
      product: "scout",
      environment,
      channel: "scout-discord",
      conversationId: requesterId,
    },
    requesterId,
  };
}

export async function scoutConversation(
  db: PrismaClient,
  input: z.output<typeof ScoutConversationSchema>,
) {
  return db.$transaction(
    async (tx) => {
      const { environment, requesterId, before } = input;
      const row = await tx.supportCase.findUnique({
        where: whereConversation(environment, requesterId),
        select: {
          number: true,
          state: true,
          scoutReadSequence: true,
          scoutHistory: { select: { metadata: true } },
          messages: {
            where: {
              kind: { in: visibleKinds },
              ...(before === undefined ? {} : { sequence: { lt: before } }),
            },
            orderBy: { sequence: "desc" },
            take: pageSize + 1,
            select: {
              id: true,
              kind: true,
              sequence: true,
              body: true,
              createdAt: true,
              scoutAttachments: {
                select: {
                  id: true,
                  name: true,
                  size: true,
                  state: true,
                  contentType: true,
                },
              },
              scoutDetails: true,
              delivery: { select: { state: true } },
            },
          },
        },
      });
      const restriction = await tx.scoutSenderPolicy.findUnique({
        where: { environment_requesterId: { environment, requesterId } },
        select: { muted: true },
      });
      const muted = restriction?.muted ?? false;
      if (row === null) {
        return {
          id: null,
          state: null,
          muted,
          unreadReplies: 0,
          userReadAt: null,
          messages: [],
          nextBefore: null,
        };
      }
      const unreadReplies = await tx.supportMessage.count({
        where: inboxUnreadWhere(row.number, row.scoutReadSequence),
      });
      const cursor =
        row.scoutReadSequence === 0n
          ? null
          : await tx.supportMessage.findUnique({
              where: {
                caseNumber_sequence: {
                  caseNumber: row.number,
                  // The checkpoint only stores values from message sequences.
                  sequence: Number(row.scoutReadSequence),
                },
              },
              select: { createdAt: true },
            });
      const legacy =
        row.scoutHistory === null
          ? undefined
          : LegacyMetadataSchema.parse(row.scoutHistory.metadata);
      const legacyMessages = new Map(
        legacy?.messages.map((message) => [message.sequence, message]),
      );
      const page = row.messages.slice(0, pageSize);
      return {
        id: caseId(row.number),
        state: StateSchema.parse(row.state),
        muted,
        unreadReplies,
        userReadAt: cursor?.createdAt.toISOString() ?? null,
        messages: page.map(
          ({
            id,
            kind,
            sequence,
            body,
            createdAt,
            scoutDetails,
            delivery,
            scoutAttachments,
          }) => {
            const historic = legacyMessages.get(sequence);
            const details =
              scoutDetails === null
                ? (historic ?? { source: "WEB" as const, context: {} })
                : MessageDetailsSchema.parse(scoutDetails);
            const deliveryStatus =
              delivery === null
                ? (historic?.deliveryStatus ?? null)
                : deliveryStatuses[DeliveryStateSchema.parse(delivery.state)];
            return {
              id,
              kind: MessageKindSchema.parse(kind),
              sequence,
              source: details.source,
              context: details.context,
              deliveryStatus,
              body,
              createdAt: createdAt.toISOString(),
              legacyId: historic?.id ?? null,
              attachments: scoutAttachments.map(({ state, ...file }) => ({
                ...file,
                size: Number(file.size),
                status: state,
              })),
            };
          },
        ),
        nextBefore:
          row.messages.length > pageSize
            ? (page.at(-1)?.sequence ?? null)
            : null,
      };
    },
    { isolationLevel: "RepeatableRead" },
  );
}

export async function scoutMarkRead(
  db: PrismaClient,
  input: z.output<typeof ScoutMarkReadSchema>,
): Promise<{ read: true }> {
  return db.$transaction(async (tx) => {
    const row = await tx.supportCase.findUnique({
      where: whereConversation(input.environment, input.requesterId),
      select: { number: true },
    });
    if (row === null)
      throw new SupportStoreError("NOT_FOUND", "No such message");
    await lockCase(tx, row.number);
    const message = await tx.supportMessage.findFirst({
      where: {
        ...("messageId" in input
          ? { id: input.messageId }
          : { sequence: input.sequence }),
        caseNumber: row.number,
        kind: { in: visibleKinds },
      },
      select: { sequence: true, supportCase: { select: { updatedAt: true } } },
    });
    if (message === null)
      throw new SupportStoreError("NOT_FOUND", "No such message");
    const sequence = BigInt(message.sequence);
    await tx.supportCase.updateMany({
      where: {
        number: row.number,
        scoutReadSequence: { lt: sequence },
      },
      data: {
        scoutReadSequence: sequence,
        updatedAt: message.supportCase.updatedAt,
      },
    });
    return { read: true };
  });
}

export async function eraseScoutRequester(
  db: PrismaClient,
  input: z.output<typeof ScoutEraseSchema>,
): Promise<{ deleted: true }> {
  const { environment, requesterId } = input;
  return db.$transaction(async (tx) => {
    const sender = await lockScoutSenderPolicy(tx, {
      environment,
      requesterId,
    });
    const cases = await tx.supportCase.findMany({
      where: {
        product: "scout",
        environment,
        requesterId,
        channel: { in: ["scout-web", "scout-discord"] },
      },
      select: { number: true },
      orderBy: { number: "asc" },
    });
    for (const { number } of cases) {
      await lockCase(tx, number);
      // An operator can delete a case before the requester obtains its row lock.
      const remaining = await tx.supportCase.findUnique({
        where: { number },
        select: { number: true },
      });
      if (remaining !== null) await deleteLockedCase(tx, number);
    }
    await tx.scoutAttachment.deleteMany({
      where: { environment, requesterId, messageId: null },
    });
    await tx.scoutNotification.deleteMany({
      where: { environment, requesterId },
    });
    await tx.scoutSenderPolicy.update({
      where: sender,
      data: { erasedAt: new Date() },
    });
    return { deleted: true };
  });
}

function inboxUnreadWhere(caseNumber: number, readSequence: bigint) {
  return { caseNumber, sequence: { gt: Number(readSequence) }, kind: "reply" };
}

export async function scoutUnread(
  db: PrismaClient,
  input: z.output<typeof ScoutRequesterScopeSchema>,
) {
  return db.$transaction(
    async (tx) => {
      const row = await tx.supportCase.findUnique({
        where: whereConversation(input.environment, input.requesterId),
        select: { number: true, scoutReadSequence: true },
      });
      if (row === null) return { count: 0 };
      return {
        count: await tx.supportMessage.count({
          where: inboxUnreadWhere(row.number, row.scoutReadSequence),
        }),
      };
    },
    { isolationLevel: "RepeatableRead" },
  );
}
