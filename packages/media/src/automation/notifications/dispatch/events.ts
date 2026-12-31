import type { Prisma } from "#generated/prisma/client.ts";
import { dispatchToRecipients } from "./direct.ts";
import {
  effectivePreference,
  isKindEnabledForPreference,
} from "./preferences.ts";
import { legacyRecoveryEpoch } from "#shared/legacy-markers.ts";

/** Notify opt-in owners when a non-owner member submits a new request. */
export async function dispatchNewRequestNotification(
  tx: Prisma.TransactionClient,
  input: {
    actorId: string;
    actorRole: string;
    requestId: string;
    requesterUserId: string;
    mediaId: string;
    mediaTitle: string;
    mediaKind: string;
  },
): Promise<void> {
  if (input.actorRole === "owner") return;
  const owners = await tx.mediaUser.findMany({
    where: { role: "owner", restricted: false },
    include: { notificationPreference: true },
    orderBy: { id: "asc" },
  });
  const optedInOwners = owners.filter((owner) =>
    isKindEnabledForPreference(
      "new_request",
      effectivePreference(owner.notificationPreference),
    ),
  );
  if (optedInOwners.length === 0) return;
  const requester = await tx.mediaUser.findUnique({
    where: { id: input.requesterUserId },
    select: { displayName: true },
  });
  const requesterName = requester?.displayName ?? "A library member";
  const event = await tx.applicationEvent.create({
    data: {
      mediaId: input.mediaId,
      actorId: input.actorId,
      kind: "new_request",
      payload: {
        requestId: input.requestId,
        requesterUserId: input.requesterUserId,
        requesterName,
        mediaTitle: input.mediaTitle,
        mediaKind: input.mediaKind,
        ...legacyRecoveryEpoch,
      },
    },
  });
  await dispatchToRecipients(tx, {
    eventId: event.id,
    kind: "new_request",
    recipients: optedInOwners,
    rendered: {
      title: `${requesterName} requested ${input.mediaTitle}`,
      body: "Review request status or pick a release manually.",
      href: `/media/${encodeURIComponent(input.mediaId)}`,
    },
  });
}
