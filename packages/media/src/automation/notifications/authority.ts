import type { Prisma } from "#generated/prisma/client.ts";
import { VerificationAuthoritySchema } from "#shared/notification-authority.ts";
import type { Delivery } from "./message.ts";

/** Caller holds recipient/preferences → delivery locks through the effect. */
export async function deliveryAuthority(
  tx: Prisma.TransactionClient,
  delivery: Delivery,
): Promise<string | null> {
  // Nothing raises these any more. A stored one describes an earlier state.
  if (delivery.event.kind === "owner_health") return "owner_health_superseded";
  return delivery.event.kind === "email_verification"
    ? verificationAuthority(tx, delivery)
    : null;
}

async function verificationAuthority(
  tx: Prisma.TransactionClient,
  delivery: Delivery,
): Promise<string | null> {
  const payload = VerificationAuthoritySchema.safeParse(delivery.event.payload);
  if (
    !payload.success ||
    delivery.channel !== "email" ||
    delivery.event.mediaId !== null ||
    delivery.event.actorId !== delivery.userId ||
    payload.data.requesterId !== delivery.userId ||
    delivery.user.restricted
  )
    return "email_verification_protected";
  const record = await tx.emailVerification.findUnique({
    where: { id: payload.data.verificationId },
  });
  return record?.userId === delivery.userId && record.expiresAt > new Date()
    ? null
    : "email_verification_superseded";
}
