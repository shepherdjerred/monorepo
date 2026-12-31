import {
  DiscordAccountIdSchema,
  type DiscordAccountId,
} from "@scout-for-lol/data";
import { z } from "zod";
import { isPolicyEnabled } from "#src/configuration/flags.ts";
import { sendDM } from "#src/discord/utils/dm.ts";
import { prisma } from "#src/database/index.ts";
import { deliverSupportReply } from "#src/lib/discord/support-reply.ts";
import { supportReplyText } from "#src/discord/utils/feedback.ts";
import { configuredScoutSupportDelivery } from "#src/support/central-support.ts";
import {
  lockScoutSupportSender,
  scoutLegacySupportFrozen,
} from "#src/support/sender-throttle.ts";

type Delivery = {
  readonly id: string;
  readonly attemptId: string;
  readonly requesterId: string;
  readonly conversationId: string;
  readonly body: string;
};
type Result =
  | { state: "delivered"; externalReceipt: string }
  | { state: "failed" | "unknown" };

type ScoutReplyCheck = NonNullable<
  ReturnType<typeof configuredScoutSupportDelivery>
>["adapter"]["checkDelivery"]["query"];

type ReplyQueue = {
  claim: (requestId: string) => Promise<Delivery | null>;
  check: (
    receipt: Pick<Delivery, "id" | "attemptId">,
    signal: AbortSignal,
  ) => Promise<Exclude<Awaited<ReturnType<ScoutReplyCheck>>, boolean>>;
  settle: (
    receipt: Pick<Delivery, "id" | "attemptId"> & Result,
  ) => Promise<void>;
};

async function sendUserReply(
  userId: DiscordAccountId,
  delivery: Delivery,
  check: ReplyQueue["check"],
): Promise<Result | null> {
  return await prisma.$transaction(
    async (tx) => {
      const signal = AbortSignal.timeout(20_000);
      await tx.$executeRaw`SET LOCAL lock_timeout = '3s'`;
      await lockScoutSupportSender(tx, userId);
      if (!(await scoutLegacySupportFrozen(tx))) return { state: "failed" };
      const permission = await check(delivery, signal);
      if (permission === "muted") return { state: "failed" };
      if (permission !== "ready") return null;

      const nonce = Buffer.from(
        delivery.id.replaceAll("-", ""),
        "hex",
      ).toString("base64url");
      const progress: { attempted: boolean; receipt?: string } = {
        attempted: false,
      };
      const status = await sendDM({
        userId,
        kind: "support_reply",
        message: supportReplyText(delivery.body),
        suppressMentions: true,
        delivery: async (recipient, content) => {
          await deliverSupportReply(recipient, content, {
            nonce,
            signal,
            onAttempt: () => {
              progress.attempted = true;
            },
            onReceipt: (url) => {
              progress.receipt = url;
            },
          });
        },
      });
      if (status === "sent" && progress.receipt !== undefined) {
        return { state: "delivered", externalReceipt: progress.receipt };
      }
      return {
        state:
          status !== "dm_disabled" && progress.attempted ? "unknown" : "failed",
      };
    },
    { maxWait: 3000, timeout: 30_000 },
  );
}

async function outcome(
  delivery: Delivery,
  send: typeof sendUserReply,
  check: ReplyQueue["check"],
): Promise<Result | null> {
  const recipient = delivery.requesterId.startsWith("discord:")
    ? DiscordAccountIdSchema.safeParse(
        delivery.requesterId.slice("discord:".length),
      ).data
    : undefined;
  if (
    recipient === undefined ||
    delivery.conversationId !== delivery.requesterId ||
    !z.uuid().safeParse(delivery.id).success
  )
    return { state: "failed" };
  try {
    return await send(recipient, delivery, check);
  } catch {
    // A storage failure can occur after the Discord request leaves.
    return { state: "unknown" };
  }
}

/** Claims one approved reply and attempts delivery through the existing Scout bot. */
export async function drainApprovedScoutReply(
  queue: ReplyQueue,
  send = sendUserReply,
): Promise<void> {
  // A restarted Activity takes a fresh claim. A timed-out claim or send must
  // never replay a prior sending claim, so Support can expire it as unknown.
  const delivery = await queue.claim(crypto.randomUUID());
  if (delivery === null) return;
  const result = await outcome(delivery, send, queue.check);
  if (result === null) return;
  const receipt = { id: delivery.id, attemptId: delivery.attemptId, ...result };
  try {
    await queue.settle(receipt);
  } catch {
    await queue.settle(receipt);
  }
}

export async function drainConfiguredScoutReply(
  signal: AbortSignal,
): Promise<void> {
  const delivery = configuredScoutSupportDelivery();
  if (
    delivery === undefined ||
    !(await isPolicyEnabled("scout_support_conversations_enabled"))
  )
    return;
  const { adapter, environment } = delivery;
  const scope = {
    product: "scout",
    environment,
    channel: "scout-discord",
  } as const;
  const options = () => ({
    signal: AbortSignal.any([signal, AbortSignal.timeout(5000)]),
  });
  await drainApprovedScoutReply({
    claim: async (requestId) =>
      await adapter.claimDelivery.mutate(
        { ...scope, requestId, workerId: "scout-support-delivery" },
        options(),
      ),
    check: async ({ id, attemptId }, deadline) => {
      const permission = await adapter.checkDelivery.query(
        { ...scope, id, attemptId, includeMute: true },
        { signal: AbortSignal.any([options().signal, deadline]) },
      );
      if (typeof permission === "boolean")
        throw new TypeError(
          "Support did not return the Scout reply permission",
        );
      return permission;
    },
    settle: async (receipt) => {
      await adapter.updateDelivery.mutate({ ...scope, ...receipt }, options());
    },
  });
}
