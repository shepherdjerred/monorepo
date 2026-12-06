import { client } from "#src/discord/client.ts";
import type { DmKind } from "#src/discord/utils/dm-contracts.ts";
import { sendDM, type DmStatus } from "#src/discord/utils/dm.ts";
import { deliveryAttemptNonce } from "#src/durable/match/delivery-intents.ts";
import {
  ChannelSendError,
  definiteChannelSendFailure,
  isReplyPermissionError,
  send,
} from "#src/league/discord/channel.ts";
import { createLogger } from "#src/logger.ts";
import { prisma } from "#src/database/index.ts";
import { DiscordMessageIdSchema } from "@scout-for-lol/domain/identity/brands.ts";
import {
  DiscordChannelIdSchema,
  type DiscordAccountId,
  type DiscordChannelId,
  type DiscordGuildId,
} from "@scout-for-lol/domain/identity/discord.ts";
import type {
  NotificationIntentKind,
  NotificationTarget,
} from "@scout-for-lol/domain/notifications/intent.ts";
import type { ScoutNotificationDeliveryResult } from "@scout-for-lol/temporal/activity-contracts";
import type { MessageCreateOptions } from "discord.js";

const logger = createLogger("scout-v2-notification-delivery");

/**
 * Classify a failed channel send into the domain's vocabulary, or report that
 * nobody can say.
 */
export function classifyChannelSendFailure(
  error: ChannelSendError,
): ScoutNotificationDeliveryResult {
  const reason = definiteChannelSendFailure(error);
  return reason === undefined
    ? { outcome: "unknown" }
    : { outcome: "failed", failure: { classification: "terminal", reason } };
}

/** A caught error is ambiguous only after the Discord request may have left. */
export function classifyDmSendStatus(
  status: DmStatus,
  sendAttempted: boolean,
): ScoutNotificationDeliveryResult {
  switch (status) {
    case "unknown":
      return { outcome: "unknown" };
    case "sent":
      return { outcome: "delivered" };
    case "dm_disabled":
      return {
        outcome: "failed",
        failure: { classification: "terminal", reason: "dm-disabled" },
      };
    case "budget_exhausted":
      return {
        outcome: "failed",
        failure: { classification: "terminal", reason: "budget-exhausted" },
      };
    case "deferred":
      return {
        outcome: "failed",
        failure: { classification: "retryable", reason: "service-unavailable" },
      };
    case "failed":
      return sendAttempted
        ? { outcome: "unknown" }
        : {
            outcome: "failed",
            failure: {
              classification: "retryable",
              reason: "service-unavailable",
            },
          };
  }
}

async function sendWithoutReply(
  options: MessageCreateOptions,
  channelId: DiscordChannelId,
  guildId: DiscordGuildId | undefined,
): Promise<ScoutNotificationDeliveryResult> {
  const { reply: _reply, ...plain } = options;
  try {
    const sent = await send(plain, channelId, guildId);
    return {
      outcome: "delivered",
      messageId: DiscordMessageIdSchema.parse(sent.id),
    };
  } catch (error) {
    return error instanceof ChannelSendError
      ? classifyChannelSendFailure(error)
      : { outcome: "unknown" };
  }
}

async function sendSingleChannelMessage(args: {
  message: MessageCreateOptions;
  channelId: DiscordChannelId;
  nonceKey: string;
  guildId: DiscordGuildId | undefined;
  allowReplyFallback: boolean;
}): Promise<ScoutNotificationDeliveryResult> {
  const { message, channelId, nonceKey, guildId, allowReplyFallback } = args;
  const options = {
    ...message,
    nonce: deliveryAttemptNonce(nonceKey),
    enforceNonce: true,
  };
  const target = DiscordChannelIdSchema.parse(channelId);
  try {
    const sent = await send(options, target, guildId);
    return {
      outcome: "delivered",
      messageId: DiscordMessageIdSchema.parse(sent.id),
    };
  } catch (error) {
    if (!(error instanceof ChannelSendError)) {
      return { outcome: "unknown" };
    }
    return allowReplyFallback &&
      options.reply !== undefined &&
      isReplyPermissionError(error)
      ? await sendWithoutReply(options, target, guildId)
      : classifyChannelSendFailure(error);
  }
}

async function sendToChannel(args: {
  message: MessageCreateOptions;
  additionalMessages?: readonly string[];
  channelId: DiscordChannelId;
  attemptNonce: string;
  guildId: DiscordGuildId | undefined;
}): Promise<ScoutNotificationDeliveryResult> {
  const {
    message,
    additionalMessages = [],
    channelId,
    attemptNonce,
    guildId,
  } = args;
  const firstResult = await sendSingleChannelMessage({
    message,
    channelId,
    nonceKey: attemptNonce,
    guildId,
    allowReplyFallback: true,
  });
  if (firstResult.outcome !== "delivered" || additionalMessages.length === 0) {
    return firstResult;
  }
  for (const [index, content] of additionalMessages.entries()) {
    const chunkIndex = index + 1;
    const chunkResult = await sendSingleChannelMessage({
      message: {
        content,
        ...(message.allowedMentions === undefined
          ? {}
          : { allowedMentions: message.allowedMentions }),
      },
      channelId,
      nonceKey: `${attemptNonce}:${chunkIndex.toString()}`,
      guildId,
      allowReplyFallback: false,
    });
    if (chunkResult.outcome !== "delivered") {
      // Chunk 0 has already posted to Discord. Any failure on a follow-up
      // chunk leaves the channel partially updated, so an automatic retry
      // would post chunk 0 again under a fresh nonce; park in `unknown` for
      // operator resolution.
      return { outcome: "unknown" };
    }
  }
  return firstResult;
}

async function sendToAccount(input: {
  message: MessageCreateOptions;
  accountId: DiscordAccountId;
  kind: NotificationIntentKind;
  guildId: DiscordGuildId | undefined;
  reservation?: { id: number; kind: DmKind } | undefined;
}): Promise<ScoutNotificationDeliveryResult> {
  const { message, accountId, kind, guildId, reservation } = input;
  let sendAttempted = false;
  try {
    const status = await sendDM({
      client,
      userId: accountId,
      message: message.content ?? "",
      kind:
        reservation?.kind ??
        (kind === "dare-status" ? "dare_notification" : "match_notification"),
      ...(reservation === undefined ? {} : { reservationId: reservation.id }),
      ...(guildId === undefined ? {} : { guildId }),
      suppressMentions:
        kind === "dare-status" || kind === "product-announcement",
      prisma,
      onSendAttempt: () => {
        sendAttempted = true;
      },
    });
    return classifyDmSendStatus(status, sendAttempted);
  } catch (error) {
    logger.error(`Audited DM delivery to ${accountId} failed`, error);
    return classifyDmSendStatus("failed", sendAttempted);
  }
}

export async function deliverToTarget(args: {
  message: MessageCreateOptions;
  additionalMessages?: readonly string[];
  target: NotificationTarget;
  attemptNonce: string;
  guildId: DiscordGuildId | undefined;
  kind: NotificationIntentKind;
  reservation?: { id: number; kind: DmKind };
}): Promise<ScoutNotificationDeliveryResult> {
  switch (args.target.kind) {
    case "channel":
      return await sendToChannel({
        message: args.message,
        ...(args.additionalMessages === undefined
          ? {}
          : { additionalMessages: args.additionalMessages }),
        channelId: args.target.channelId,
        attemptNonce: args.attemptNonce,
        guildId: args.guildId,
      });
    case "dm":
      return await sendToAccount({ ...args, accountId: args.target.accountId });
  }
}
