import type { Prisma } from "#generated/prisma/client.ts";
import {
  enqueueExternalChannelDeliveries,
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

export async function dispatchToRecipients(
  tx: Prisma.TransactionClient,
  input: {
    eventId: string;
    kind: string;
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
        rendered: input.rendered,
        now,
      });
    }
    await enqueueExternalChannelDeliveries(tx, {
      eventId: input.eventId,
      kind: input.kind,
      userId: user.id,
      now,
      preference: {
        ...pref,
        emailEnabled:
          pref.emailEnabled &&
          user.email !== null &&
          user.emailVerifiedAt !== null,
        discordEnabled: pref.discordEnabled && user.discordId !== null,
      },
    });
  }
}
