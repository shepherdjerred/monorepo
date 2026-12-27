import type { Prisma } from "#generated/prisma/client.ts";
import { queueOperation } from "#automation/store.ts";
import { defaultIntent } from "#shared/editions/scope.ts";
import { legacyRecoveryEpoch } from "#shared/legacy-markers.ts";

type WarningDecision = Prisma.RetentionDecisionGetPayload<{
  include: { media: { include: { intents: true; holds: true } } };
}>;

/** Delivery rechecks current intent, pending state and holds after its durable claim. */
export function retentionWarningCurrent(
  decision: WarningDecision,
  expected: {
    mediaId: string | null;
    generation: number;
  },
): boolean {
  if (decision.mediaId !== expected.mediaId || decision.edition !== "default")
    return false;
  const intent = defaultIntent(decision.media.intents);
  return (
    decision.generation === expected.generation &&
    intent?.generation === expected.generation &&
    ["warning_pending", "grace_period"].includes(decision.state) &&
    !decision.media.holds.some(
      (hold) => hold.isPin || hold.until === null || hold.until > new Date(),
    )
  );
}

export async function createWarning(
  tx: Prisma.TransactionClient,
  item: {
    id: string;
    requests: Prisma.MediaRequestGetPayload<{
      include: { user: { include: { notificationPreference: true } } };
    }>[];
    recipients?: {
      userId: string;
      user: Prisma.MediaUserGetPayload<{
        include: { notificationPreference: true };
      }>;
    }[];
  },
  generation: number,
) {
  const decisionId = crypto.randomUUID();
  await tx.retentionDecision.create({
    data: {
      id: decisionId,
      mediaId: item.id,
      generation,
      edition: "default",
      state: "eligible",
      evidence: legacyRecoveryEpoch,
    },
  });
  const event = await tx.applicationEvent.create({
    data: {
      mediaId: item.id,
      kind: "retention_warning",
      payload: { decisionId, generation },
    },
  });
  const decision = await tx.retentionDecision.update({
    where: { id: decisionId },
    data: {
      state: "warning_pending",
      version: { increment: 1 },
      evidence: { warningEventId: event.id, ...legacyRecoveryEpoch },
    },
  });
  await queueWarningDeliveries(tx, {
    recipients:
      item.recipients ??
      item.requests.filter((request) => request.user.role !== "owner"),
    eventId: event.id,
  });
  return decision;
}

async function queueWarningDeliveries(
  tx: Prisma.TransactionClient,
  input: {
    recipients: {
      userId: string;
      user: Prisma.MediaUserGetPayload<{
        include: { notificationPreference: true };
      }>;
    }[];
    eventId: string;
  },
) {
  for (const claim of input.recipients) {
    const preference = claim.user.notificationPreference;
    const channels = [
      "in_app",
      preference?.emailEnabled === true &&
      claim.user.emailVerifiedAt !== null &&
      claim.user.email !== null
        ? "email"
        : null,
      preference?.discordEnabled === true && claim.user.discordId !== null
        ? "discord"
        : null,
    ].filter((channel) => channel !== null);
    for (const channel of channels) {
      const notification = await tx.notificationDelivery.create({
        data: {
          eventId: input.eventId,
          userId: claim.userId,
          channel,
          state: "pending",
          ...(channel === "in_app" ? { href: "/library/leaving" } : {}),
        },
      });
      if (channel !== "in_app")
        await queueOperation(tx, {
          key: `notification:${notification.id}`,
          kind: "deliver_notification",
          targetId: notification.id,
          userId: claim.userId,
          payload: { notificationId: notification.id },
        });
    }
  }
}
