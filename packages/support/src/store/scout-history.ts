import type { PrismaClient } from "#prisma/client.ts";
import {
  caseId,
  StateSchema,
  type Environment,
} from "@shepherdjerred/ops-model/support/contract.ts";
import type {
  ScoutConversationSchema,
  ScoutMarkReadSchema,
} from "@shepherdjerred/ops-model/support/scout.ts";
import { z } from "zod";
import { lockCase, SupportStoreError } from "./primitives.ts";

const pageSize = 50;
const visibleKinds = ["inbound", "reply"];
const MessageKindSchema = z.enum(["inbound", "reply"]);

const LegacyMetadataSchema = z.object({
  messages: z.array(
    z.object({ id: z.int().positive(), sequence: z.int().positive() }),
  ),
  attachments: z.array(
    z.object({
      id: z.string(),
      feedbackId: z.int().positive(),
      name: z.string(),
      size: z.int().nonnegative(),
      status: z.enum(["STORED", "FAILED"]),
      contentType: z.string(),
    }),
  ),
});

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
          messages: [],
          nextBefore: null,
        };
      }
      // The checkpoint only stores values from the integer message sequence.
      const unreadReplies = await tx.supportMessage.count({
        where: {
          caseNumber: row.number,
          sequence: { gt: Number(row.scoutReadSequence) },
          kind: "reply",
        },
      });
      const legacy =
        row.scoutHistory === null
          ? undefined
          : LegacyMetadataSchema.parse(row.scoutHistory.metadata);
      const legacyIds = new Map(
        legacy?.messages.map(({ id, sequence }) => [sequence, id]),
      );
      const attachments = Map.groupBy(
        legacy?.attachments ?? [],
        (file) => file.feedbackId,
      );
      const page = row.messages.slice(0, pageSize);
      return {
        id: caseId(row.number),
        state: StateSchema.parse(row.state),
        muted,
        unreadReplies,
        messages: page.map(({ id, kind, sequence, body, createdAt }) => {
          const legacyId = legacyIds.get(sequence);
          return {
            id,
            kind: MessageKindSchema.parse(kind),
            body,
            createdAt: createdAt.toISOString(),
            legacyId: legacyId ?? null,
            attachments:
              legacyId === undefined
                ? []
                : (attachments.get(legacyId) ?? []).map(
                    ({ id: fileId, name, size, status, contentType }) => ({
                      id: fileId,
                      name,
                      size,
                      status,
                      contentType,
                    }),
                  ),
          };
        }),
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
        id: input.messageId,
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
