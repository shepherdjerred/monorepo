import { z } from "zod";
import type { Prisma } from "#generated/prisma/client.ts";
import type { CredentialCipher } from "#application/security.ts";

export type Delivery = Prisma.NotificationDeliveryGetPayload<{
  include: { event: true; user: { include: { notificationPreference: true } } };
}>;

export function personalTarget(
  delivery: Delivery,
): { channel: "email" | "discord"; recipient: string } | null {
  const channel = z.enum(["email", "discord"]).parse(delivery.channel);
  const preference = delivery.user.notificationPreference;
  const recipient =
    channel === "email" ? delivery.user.email : delivery.user.discordId;
  const enabled =
    channel === "email"
      ? preference?.emailEnabled === true &&
        delivery.user.emailVerifiedAt !== null
      : preference?.discordEnabled === true;
  if (recipient === null || !enabled) return null;
  if (delivery.event.kind === "media_upgraded" && preference?.upgrades !== true)
    return null;
  return ["files_quarantined", "files_purged"].includes(delivery.event.kind) &&
    preference?.removalCompleted !== true
    ? null
    : { channel, recipient };
}

export async function markDeliveryUnavailable(
  tx: Prisma.TransactionClient,
  deliveryId: string,
  reason: string | undefined,
) {
  await tx.notificationDelivery.update({
    where: { id: deliveryId },
    data: {
      state: "failed",
      failureReason: reason ?? "recipient_or_event_unavailable",
      version: { increment: 1 },
    },
  });
}

export async function composeEmailVerification(
  tx: Prisma.TransactionClient,
  context: { cipher: CredentialCipher; publicOrigin: string },
  delivery: Delivery,
) {
  if (delivery.channel !== "email")
    throw new Error("Invalid verification channel");
  const { verificationId } = z
    .object({ verificationId: z.string() })
    .parse(delivery.event.payload);
  const record = await tx.emailVerification.findUnique({
    where: { id: verificationId },
  });
  if (record?.userId !== delivery.userId || record.expiresAt <= new Date())
    return null;
  const url = new URL("/notifications/email", context.publicOrigin);
  url.hash = new URLSearchParams({
    verify: context.cipher.decrypt(record.encryptedToken, `email:${record.id}`),
  }).toString();
  return {
    channel: "email" as const,
    recipient: record.email,
    subject: "Verify your Media email",
    text: `Verify this address while signed in to Media: ${url.toString()}`,
  };
}
