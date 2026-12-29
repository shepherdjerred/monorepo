import { z } from "zod";
import type { Prisma } from "#generated/prisma/client.ts";
import {
  effectivePreference,
  isKindEnabledForPreference,
} from "./dispatch/preferences.ts";

export type Delivery = Prisma.NotificationDeliveryGetPayload<{
  include: { event: true; user: { include: { notificationPreference: true } } };
}>;

export function personalTarget(
  delivery: Delivery,
): { channel: "email" | "discord"; recipient: string } | null {
  if (delivery.user.restricted) return null;
  const channel = z.enum(["email", "discord"]).parse(delivery.channel);
  const preference = effectivePreference(delivery.user.notificationPreference);
  const recipient =
    channel === "email" ? delivery.user.email : delivery.user.discordId;
  const enabled =
    channel === "email"
      ? preference.emailEnabled && delivery.user.emailVerifiedAt !== null
      : preference.discordEnabled;
  if (recipient === null || !enabled) return null;
  return isKindEnabledForPreference(delivery.event.kind, preference)
    ? { channel, recipient }
    : null;
}
