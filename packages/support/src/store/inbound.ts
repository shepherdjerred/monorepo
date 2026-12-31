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
import { ScoutRequesterSchema } from "@shepherdjerred/ops-model/support/scout.ts";
import {
  tsmcHistoryScope,
  TsmcHistoryScopeSchema,
} from "@shepherdjerred/ops-model/support/tsmc.ts";
import { caseHistorySelect, requesterHistory } from "./case-records.ts";
import {
  lockCase,
  lockScope,
  recordEvent,
  signature,
  SupportStoreError,
  uniqueCollision,
} from "./primitives.ts";
import { scoutHistoricalSignature, sourceEventKey } from "./scout-receipts.ts";
import {
  attachScoutFiles,
  type ScoutIntakeAttachments,
} from "./scout-attachments.ts";
import { lockScoutSenderPolicy } from "./scout-sender-policy.ts";
import { queueScoutReceipt } from "./scout-notifications.ts";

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

function isNativeScout(input: Inbound): boolean {
  return (
    input.product === "scout" &&
    (input.channel === "scout-web" || input.channel === "scout-discord") &&
    ScoutRequesterSchema.safeParse(input.requesterId).success
  );
}

function canonicalChannel(input: Inbound) {
  return isNativeScout(input) ? "scout-discord" : input.channel;
}

async function lockTsmcIntake(tx: Prisma.TransactionClient, input: Inbound) {
  const scope = TsmcHistoryScopeSchema.safeParse({
    environment: input.environment,
    server: input.requesterId?.split(":")[0],
  }).data;
  if (scope === undefined) {
    throw new SupportStoreError("BAD_REQUEST", "Invalid TSMC server");
  }
  await lockScope(tx, tsmcHistoryScope(scope));
  const receipt = await tx.supportTsmcImportReceipt.findUnique({
    where: { environment_server: scope },
    select: { server: true },
  });
  if (receipt === null) {
    throw new SupportStoreError(
      "CONFLICT",
      "TSMC history import is incomplete",
    );
  }
}

async function lockScoutSender(tx: Prisma.TransactionClient, input: Inbound) {
  const { environment, requesterId } = input;
  if (requesterId === null || !isNativeScout(input)) return null;
  if (input.conversationId !== input.requesterId) {
    throw new SupportStoreError(
      "BAD_REQUEST",
      "Invalid Scout conversation identity",
    );
  }
  return lockScoutSenderPolicy(tx, { environment, requesterId });
}

async function consumeScoutBudget(
  tx: Prisma.TransactionClient,
  where: Prisma.ScoutSenderPolicyWhereUniqueInput,
) {
  const policy = await tx.scoutSenderPolicy.findUniqueOrThrow({ where });
  if (policy.muted) {
    throw new SupportStoreError("FORBIDDEN", "This conversation is muted");
  }
  const now = new Date();
  const cutoff = now.getTime() - 60_000;
  const recent = policy.inboundAt.filter((time) => time.getTime() > cutoff);
  if (recent.length >= 10) {
    throw new SupportStoreError(
      "TOO_MANY_REQUESTS",
      "Scout received ten messages from this account in the past minute",
    );
  }
  await tx.scoutSenderPolicy.update({
    where,
    data: { inboundAt: [...recent, now] },
  });
}

function replay(
  receipt: SourceReceipt,
  expected: string,
  input: Inbound,
): IngressResult {
  if (receipt.caseNumber === null) return { deleted: true };
  const historicalReplay =
    input.requesterId !== null &&
    receipt.signature ===
      scoutHistoricalSignature(input.requesterId, input.body);
  if (!historicalReplay && receipt.signature !== expected) {
    throw new SupportStoreError(
      "CONFLICT",
      "That source event ID already has a different payload",
    );
  }
  return { id: caseId(receipt.caseNumber), revision: receipt.revision };
}

async function locateCase(tx: Prisma.TransactionClient, input: Inbound) {
  const { product, environment, requesterId, caseId: followUp } = input;
  const channel = canonicalChannel(input);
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
  scoutDetails?: Prisma.InputJsonObject,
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
          ...(scoutDetails === undefined ? {} : { scoutDetails }),
        },
      },
    },
  });
}

async function recordScoutIntakeDetails(
  tx: Prisma.TransactionClient,
  owner: { environment: Inbound["environment"]; requesterId: string },
  row: { number: number; revision: number },
  {
    key,
    needsReceipt,
    attachments,
  }: {
    key: string;
    needsReceipt: boolean;
    attachments: ScoutIntakeAttachments | undefined;
  },
) {
  if (attachments === undefined && !needsReceipt) return;
  const message = await tx.supportMessage.findUniqueOrThrow({
    where: {
      caseNumber_sequence: { caseNumber: row.number, sequence: row.revision },
    },
    select: { id: true },
  });
  if (attachments !== undefined)
    await attachScoutFiles(tx, owner, message.id, attachments);
  if (needsReceipt) await queueScoutReceipt(tx, owner, message.id, key);
}

export async function ingest(
  db: PrismaClient,
  input: Inbound,
  scoutDetails?: Prisma.InputJsonObject,
  attachments?: ScoutIntakeAttachments,
): Promise<IngressResult> {
  const { product, environment, channel, eventId } = input;
  const key = sourceEventKey(product, environment, channel, eventId);
  const expected = signature(
    scoutDetails === undefined
      ? input
      : {
          input,
          scoutDetails,
          ...(attachments === undefined
            ? {}
            : {
                web: attachments.web,
                discord: attachments.discord.map(
                  ({ url: _url, ...file }) => file,
                ),
              }),
        },
  );
  const where = { key };
  const tsmc = product === "tsmc";
  if (!tsmc) {
    const original = await db.supportSourceEvent.findUnique({ where });
    if (original !== null) return replay(original, expected, input);
  }

  // Concurrent events for a brand-new conversation may both attempt creation.
  // A unique-key loser can append to the winner; a retried event replays its receipt.
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      return await db.$transaction(async (tx) => {
        if (tsmc) await lockTsmcIntake(tx, input);
        const scout = await lockScoutSender(tx, input);
        if (tsmc || scout !== null) {
          const receipt = await tx.supportSourceEvent.findUnique({ where });
          if (receipt !== null) return replay(receipt, expected, input);
        }
        if (scout !== null) await consumeScoutBudget(tx, scout);
        const existing = await locateCase(tx, input);
        const row =
          existing === null
            ? await tx.supportCase.create({
                data: {
                  product,
                  environment,
                  channel: canonicalChannel(input),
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
                      ...(scoutDetails === undefined ? {} : { scoutDetails }),
                    },
                  },
                },
              })
            : await append(tx, input, existing.number, scoutDetails);
        if (scout !== null)
          await recordScoutIntakeDetails(
            tx,
            scout.environment_requesterId,
            row,
            {
              key,
              needsReceipt: scoutDetails?.["source"] === "DISCORD_DM",
              attachments,
            },
          );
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
      if (receipt !== null) return replay(receipt, expected, input);
      if (attempt !== 0 || !uniqueCollision(error)) throw error;
    }
  }
  throw new Error("Support source event did not settle");
}
