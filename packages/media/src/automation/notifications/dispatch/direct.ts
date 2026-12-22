import type { Prisma } from "#generated/prisma/client.ts";
import {
  queueDeliveryWithDelay,
  upsertInAppDelivery,
  type InAppRender,
} from "./in-app.ts";
import {
  effectivePreference,
  isKindEnabledForPreference,
} from "./preferences.ts";

export type RecipientUser = Prisma.MediaUserGetPayload<{
  include: { notificationPreference: true };
}>;

export async function currentRecoveryEpoch(
  tx: Prisma.TransactionClient,
): Promise<number> {
  const runtime = await tx.mediaRuntimeState.findUnique({
    where: { id: "singleton" },
    select: { recoveryEpoch: true },
  });
  return runtime?.recoveryEpoch ?? 0;
}

export function clipText(value: string, maxLength = 180): string {
  const normalized = value.trim().replaceAll(/\s+/gu, " ");
  return normalized.length <= maxLength
    ? normalized
    : `${normalized.slice(0, maxLength - 1)}…`;
}

export function formatIssueTarget(input: {
  mediaTitle: string;
  seasonNumber: number | null;
  episodeNumber: number | null;
}): string {
  if (input.seasonNumber !== null && input.episodeNumber !== null) {
    const s = String(input.seasonNumber).padStart(2, "0");
    const e = String(input.episodeNumber).padStart(2, "0");
    return `${input.mediaTitle} S${s}E${e}`;
  }
  if (input.seasonNumber !== null) {
    return `${input.mediaTitle} Season ${String(input.seasonNumber)}`;
  }
  return input.mediaTitle;
}

export async function dispatchToRecipients(
  tx: Prisma.TransactionClient,
  input: {
    eventId: string;
    kind: string;
    epoch: number;
    recipients: readonly RecipientUser[];
    rendered: InAppRender;
    now?: Date;
  },
): Promise<void> {
  const now = input.now ?? new Date();
  for (const user of input.recipients) {
    if (user.restricted) continue;
    const pref = effectivePreference(user.notificationPreference);
    if (!isKindEnabledForPreference(input.kind, pref)) continue;
    if (pref.inAppEnabled) {
      await upsertInAppDelivery(tx, {
        eventId: input.eventId,
        userId: user.id,
        epoch: input.epoch,
        rendered: input.rendered,
        now,
      });
    }
    const channels = [
      pref.emailEnabled && user.email !== null && user.emailVerifiedAt !== null
        ? "email"
        : null,
      pref.discordEnabled && user.discordId !== null ? "discord" : null,
    ].filter((channel) => channel !== null);
    for (const channel of channels) {
      const delivery = await tx.notificationDelivery.upsert({
        where: {
          eventId_userId_channel: {
            eventId: input.eventId,
            userId: user.id,
            channel,
          },
        },
        create: {
          eventId: input.eventId,
          userId: user.id,
          channel,
          state: "pending",
          recoveryEpoch: input.epoch,
        },
        update: {},
      });
      await queueDeliveryWithDelay(tx, {
        notificationId: delivery.id,
        userId: user.id,
        key: `notification:${delivery.id}`,
      });
    }
  }
}
