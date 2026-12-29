import type { Prisma, PrismaClient } from "#prisma/client.ts";
import {
  caseId,
  caseNumber,
  type AdapterCaseSchema,
  type Inbound,
  type IngressResult,
  type RequesterHistorySchema,
  type RequesterCase,
} from "@shepherdjerred/ops-model/support/contract.ts";
import type { z } from "zod";
import { caseHistorySelect, requesterHistory } from "./case-records.ts";
import {
  lockCase,
  recordEvent,
  signature,
  SupportStoreError,
  uniqueCollision,
} from "./primitives.ts";

function readableChannels(channel: string): string[] {
  return channel === "scout-web" || channel === "scout-discord"
    ? ["scout-web", "scout-discord"]
    : [channel];
}

function requesterScope({
  product,
  environment,
  channel,
  requesterId,
}: z.output<typeof RequesterHistorySchema>): Prisma.SupportCaseWhereInput {
  return {
    product,
    environment,
    requesterId,
    channel: { in: readableChannels(channel) },
  };
}

export async function requesterList(
  db: PrismaClient,
  input: z.output<typeof RequesterHistorySchema>,
): Promise<RequesterCase[]> {
  const found = await db.supportCase.findMany({
    where: requesterScope(input),
    select: caseHistorySelect,
    orderBy: { number: "desc" },
    take: 100,
  });
  return found.map((row) => requesterHistory(row));
}

export async function requesterGet(
  db: PrismaClient,
  input: z.output<typeof AdapterCaseSchema>,
): Promise<RequesterCase> {
  const row = await db.supportCase.findFirst({
    where: { ...requesterScope(input), number: caseNumber(input.id) },
    select: caseHistorySelect,
  });
  if (row === null) throw new SupportStoreError("NOT_FOUND", "No such case");
  return requesterHistory(row);
}

type SourceReceipt = {
  caseNumber: number | null;
  signature: string | null;
  revision: number;
};

function replay(receipt: SourceReceipt, expected: string): IngressResult {
  if (receipt.caseNumber === null) return { deleted: true };
  if (receipt.signature !== expected) {
    throw new SupportStoreError(
      "CONFLICT",
      "That source event ID already has a different payload",
    );
  }
  return { id: caseId(receipt.caseNumber), revision: receipt.revision };
}

async function locateCase(tx: Prisma.TransactionClient, input: Inbound) {
  const {
    product,
    environment,
    channel,
    requesterId,
    caseId: followUp,
  } = input;
  const bySource = await tx.supportCase.findUnique({
    where: {
      product_environment_channel_conversationId: {
        product,
        environment,
        channel,
        conversationId:
          input.requesterId === null ? input.eventId : input.conversationId,
      },
    },
  });
  if (
    bySource !== null &&
    followUp !== undefined &&
    bySource.number !== caseNumber(followUp)
  ) {
    throw new SupportStoreError(
      "CONFLICT",
      "The conversation belongs to a different case",
    );
  }
  if (followUp === undefined) return bySource;
  if (requesterId === null)
    throw new SupportStoreError(
      "BAD_REQUEST",
      "A follow-up needs a verified requester",
    );
  const target =
    bySource ??
    (await tx.supportCase.findFirst({
      where: {
        ...requesterScope({ product, environment, channel, requesterId }),
        number: caseNumber(followUp),
      },
    }));
  if (target === null) throw new SupportStoreError("NOT_FOUND", "No such case");
  if (
    channel === target.channel &&
    target.conversationId !== input.conversationId
  ) {
    throw new SupportStoreError(
      "CONFLICT",
      "The follow-up targets a different conversation",
    );
  }
  return target;
}

async function append(
  tx: Prisma.TransactionClient,
  input: Inbound,
  number: number,
) {
  await lockCase(tx, number);
  const current = await tx.supportCase.findUnique({ where: { number } });
  if (current === null)
    throw new SupportStoreError("NOT_FOUND", "No such case");
  if (current.requesterId !== input.requesterId) {
    throw new SupportStoreError("NOT_FOUND", "No such case");
  }
  const invalidated = await tx.supportDelivery.updateMany({
    where: { caseNumber: number, state: "pending" },
    data: { state: "failed" },
  });
  const revision = current.revision + 1;
  return tx.supportCase.update({
    where: { number },
    data: {
      revision,
      lastInboundRevision: revision,
      state: input.requesterId === null ? "investigating" : "needs-reply",
      ...(invalidated.count === 0 ? {} : { deliveryProblem: true }),
      messages: {
        create: {
          sequence: revision,
          kind: "inbound",
          author: input.author ?? input.requester,
          body: input.body,
        },
      },
    },
  });
}

export async function ingest(
  db: PrismaClient,
  input: Inbound,
): Promise<IngressResult> {
  const { product, environment, channel, eventId } = input;
  const key = signature([product, environment, channel, eventId]);
  const expected = signature(input);
  const where = { key };
  const original = await db.supportSourceEvent.findUnique({ where });
  if (original !== null) return replay(original, expected);

  // Concurrent events for a brand-new conversation may both attempt creation.
  // A unique-key loser can append to the winner; a retried event replays its receipt.
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      return await db.$transaction(async (tx) => {
        const existing = await locateCase(tx, input);
        const row =
          existing === null
            ? await tx.supportCase.create({
                data: {
                  product,
                  environment,
                  channel,
                  conversationId:
                    input.requesterId === null ? eventId : input.conversationId,
                  requesterId: input.requesterId,
                  requester: input.requester,
                  title: input.title,
                  context: input.context,
                  kind: input.kind,
                  state:
                    input.requesterId === null
                      ? "investigating"
                      : "needs-reply",
                  messages: {
                    create: {
                      sequence: 1,
                      kind: "inbound",
                      body: input.body,
                      author: input.author ?? input.requester,
                    },
                  },
                },
              })
            : await append(tx, input, existing.number);
        await tx.supportSourceEvent.create({
          data: {
            key,
            signature: expected,
            caseNumber: row.number,
            revision: row.revision,
          },
        });
        return recordEvent(tx, {
          number: row.number,
          revision: row.revision,
          type: existing === null ? "created" : "received",
          actor: `adapter:${channel}`,
        });
      });
    } catch (error) {
      const receipt = await db.supportSourceEvent.findUnique({ where });
      if (receipt !== null) return replay(receipt, expected);
      if (attempt !== 0 || !uniqueCollision(error)) throw error;
    }
  }
  throw new Error("Support source event did not settle");
}
