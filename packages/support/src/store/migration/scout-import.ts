import type { Prisma, PrismaClient } from "#prisma/client.ts";
import type {
  CaseKind,
  CaseState,
} from "@shepherdjerred/ops-model/support/contract.ts";
import {
  scoutRequesterId,
  scoutSourceChannel,
  scoutSourceEvent,
} from "@shepherdjerred/ops-model/support/scout.ts";
import { signature } from "#src/store/primitives.ts";
import {
  scoutHistoricalSignature,
  sourceEventKey,
} from "#src/store/scout-receipts.ts";
import { parseScoutSnapshot, type ScoutSnapshot } from "./scout-snapshot.ts";

type Conversation = ScoutSnapshot["conversations"][number];
type Message = ScoutSnapshot["messages"][number];
type Attachment = ScoutSnapshot["attachments"][number];

const states = {
  OPEN: "needs-reply",
  WAITING_ON_USER: "waiting-on-customer",
  RESOLVED: "resolved",
} satisfies Record<Conversation["status"], CaseState>;

const kinds = {
  HELP: "question",
  BUG: "bug",
  IDEA: "idea",
} satisfies Record<NonNullable<Conversation["category"]>, CaseKind>;

function summarize(snapshot: ScoutSnapshot) {
  return {
    environment: snapshot.environment,
    digest: signature(snapshot),
    conversations: snapshot.conversations.length,
    cases: new Set(snapshot.messages.map((message) => message.conversationId))
      .size,
    inbound: snapshot.messages.filter(
      (message) => message.direction === "INBOUND",
    ).length,
    outbound: snapshot.messages.filter(
      (message) => message.direction === "OUTBOUND",
    ).length,
    attachments: snapshot.attachments.length,
    attached: snapshot.attachments.filter((row) => row.feedbackId !== null)
      .length,
    restricted: snapshot.conversations.filter((row) => row.muted).length,
    senderThrottles: snapshot.throttles.length,
  };
}

export function inspectScoutHistory(input: unknown) {
  return summarize(parseScoutSnapshot(input));
}

function preserveAttachment(attachment: Attachment) {
  // Existing Scout storage and its authenticated download route own the bytes.
  return {
    id: attachment.id,
    feedbackId: attachment.feedbackId,
    name: attachment.name,
    size: attachment.size,
    contentType: attachment.contentType,
    status: attachment.status,
    createdAt: attachment.createdAt,
  };
}

function preserveMessage(message: Message, index: number) {
  return {
    sequence: index + 1,
    id: message.id,
    source: message.source,
    sourceEventId: message.submissionId ?? message.discordMessageId,
    readAt: message.readAt,
    deliveryStatus: message.deliveryStatus,
    deliveryCompletedAt: message.deliveryCompletedAt,
    context: message.context,
    rating: message.rating,
  };
}

function historicalReceipts(
  environment: ScoutSnapshot["environment"],
  requesterId: string,
  messages: Message[],
) {
  return messages.flatMap((message, index) => {
    const id =
      message.source === "WEB"
        ? message.submissionId
        : message.discordMessageId;
    if (id === null || message.direction !== "INBOUND") return [];
    return [
      {
        key: sourceEventKey(
          "scout",
          environment,
          scoutSourceChannel(message.source),
          scoutSourceEvent(message.source, requesterId, id),
        ),
        revision: index + 1,
        signature: scoutHistoricalSignature(requesterId, message.body),
      },
    ];
  });
}

async function importConversation(
  tx: Prisma.TransactionClient,
  environment: ScoutSnapshot["environment"],
  conversation: Conversation,
  history: { messages: Message[]; attachments: Attachment[] },
) {
  const messages = history.messages.toSorted(
    (a, b) => a.createdAt.localeCompare(b.createdAt) || a.id - b.id,
  );
  const username = conversation.username?.trim().slice(0, 120);
  const requester =
    username === undefined || username.length === 0
      ? conversation.discordId
      : username;
  const requesterId = scoutRequesterId(conversation.discordId);
  const lastInboundRevision =
    messages.findLastIndex((message) => message.direction === "INBOUND") + 1;
  const readAt = conversation.userReadAt;
  const scoutReadSequence =
    readAt === null
      ? 0
      : messages.findLastIndex(
          (message) =>
            message.createdAt < readAt ||
            (message.createdAt === readAt &&
              message.id <= conversation.userReadMessageId),
        ) + 1;
  const revision = messages.length;
  const row = await tx.supportCase.create({
    data: {
      product: "scout",
      environment,
      channel: "scout-discord",
      conversationId: requesterId,
      requesterId,
      requester,
      title: "Scout support conversation",
      context:
        conversation.category === null
          ? {}
          : { category: conversation.category },
      kind:
        conversation.category === null
          ? "question"
          : kinds[conversation.category],
      state: states[conversation.status],
      revision,
      lastInboundRevision,
      scoutReadSequence: BigInt(scoutReadSequence),
      createdAt: conversation.createdAt,
      updatedAt: conversation.lastMessageAt,
      messages: {
        create: messages.map((message, index) => ({
          sequence: index + 1,
          kind: message.direction === "INBOUND" ? "inbound" : "reply",
          author:
            message.direction === "INBOUND"
              ? (message.discordUsername ?? requester)
              : (message.authorDiscordId ?? "Scout support"),
          body: message.body,
          createdAt: message.createdAt,
        })),
      },
      sourceEvents: {
        create: historicalReceipts(environment, requesterId, messages),
      },
      scoutHistory: {
        create: {
          muted: conversation.muted,
          metadata: {
            conversationId: conversation.id,
            userReadAt: conversation.userReadAt,
            userReadMessageId: conversation.userReadMessageId,
            messages: messages.map((message, index) =>
              preserveMessage(message, index),
            ),
            attachments: history.attachments.map((attachment) =>
              preserveAttachment(attachment),
            ),
          },
        },
      },
    },
    select: {
      number: true,
      messages: { select: { id: true, sequence: true } },
    },
  });
  const messageLinks = new Map(
    row.messages.map(({ id, sequence }) => [messages[sequence - 1]?.id, id]),
  );
  await tx.scoutAttachment.createMany({
    data: history.attachments.map((attachment) => {
      const messageId = messageLinks.get(attachment.feedbackId ?? undefined);
      if (messageId === undefined)
        throw new Error("Imported Scout attachment has no matching message");
      return {
        environment,
        requesterId,
        messageId,
        id: attachment.id,
        objectKey: attachment.objectKey,
        name: attachment.name,
        size: attachment.size,
        contentType: attachment.contentType,
        digest: attachment.digest,
        state: attachment.status,
      };
    }),
  });
  await tx.supportEvent.create({
    data: {
      caseNumber: row.number,
      revision,
      type: "created",
      actor: "migration:scout",
    },
  });
}

export async function importScoutHistory(
  db: PrismaClient,
  input: unknown,
  expectedDigest: string,
) {
  const snapshot = parseScoutSnapshot(input);
  const report = summarize(snapshot);
  if (report.digest !== expectedDigest) {
    throw new Error("Scout source snapshot changed after inspection");
  }
  const created = await db.$transaction(
    async (tx) => {
      const { environment } = snapshot;
      const receipt = await tx.scoutLegacyImport.createMany({
        data: { environment, digest: report.digest },
        skipDuplicates: true,
      });
      if (receipt.count === 0) {
        const existing = await tx.scoutLegacyImport.findUniqueOrThrow({
          where: { environment },
        });
        if (existing.digest !== report.digest) {
          throw new Error(
            "A different Scout manifest has already been imported",
          );
        }
        return false;
      }
      const muted = new Set(
        snapshot.conversations
          .filter((row) => row.muted)
          .map((row) => row.discordId),
      );
      const throttles = new Map(
        snapshot.throttles.map((row) => [row.discordId, row]),
      );
      const senders = new Set([...muted, ...throttles.keys()]);
      await tx.scoutSenderPolicy.createMany({
        data: [...senders].map((discordId) => {
          const throttle = throttles.get(discordId);
          return {
            environment,
            requesterId: scoutRequesterId(discordId),
            muted: muted.has(discordId),
            inboundAt: throttle?.inboundAt ?? [],
            uploadAt: throttle?.uploadAt ?? [],
            lastReceiptAt: throttle?.lastReceiptAt ?? null,
            lastFailureNoticeAt: throttle?.lastFailureNoticeAt ?? null,
          };
        }),
      });
      const messages = Map.groupBy(
        snapshot.messages,
        (row) => row.conversationId,
      );
      const attachments = Map.groupBy(
        snapshot.attachments.filter((row) => row.feedbackId !== null),
        (row) => row.conversationId,
      );
      for (const conversation of snapshot.conversations) {
        const history = messages.get(conversation.id);
        if (history !== undefined) {
          await importConversation(tx, environment, conversation, {
            messages: history,
            attachments: attachments.get(conversation.id) ?? [],
          });
        }
      }
      return true;
    },
    { timeout: 30_000 },
  );
  return { ...report, created };
}
