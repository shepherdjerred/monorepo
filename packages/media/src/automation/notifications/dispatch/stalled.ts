import type { Prisma } from "#generated/prisma/client.ts";
import { effectiveRequestWhere } from "#infrastructure/request-claims.ts";
import {
  currentRecoveryEpoch,
  dispatchToRecipients,
  type RecipientUser,
} from "./direct.ts";
import { formatMediaSubject } from "./in-app.ts";

const STALL_REASONS: Record<string, string> = {
  stalled: "transfer stalled with no download progress",
  missing: "download files went missing",
  failed: "download client reported an error",
};

/**
 * Emit a `request_stalled` notification when an acquisition stalls or fails
 * repeatedly, notifying owners and affected requesters who have
 * `requestStalled !== false`.
 */
export async function emitRequestStalledNotification(
  tx: Prisma.TransactionClient,
  input: {
    mediaId: string;
    reason: string;
    attemptId?: string;
    epoch?: number;
    dedupeKey?: string;
  },
): Promise<void> {
  const media = await tx.mediaItem.findUnique({
    where: { id: input.mediaId },
    select: {
      id: true,
      kind: true,
      title: true,
      seasonNumber: true,
      episodeNumber: true,
      parent: {
        select: {
          kind: true,
          title: true,
          seasonNumber: true,
          parent: { select: { title: true } },
        },
      },
    },
  });
  if (media === null) return;
  const epoch = input.epoch ?? (await currentRecoveryEpoch(tx));
  const displayTitle = formatMediaSubject(media);
  const reasonText =
    STALL_REASONS[input.reason] ?? input.reason.replaceAll("_", " ");
  const dedupeKey =
    input.dedupeKey ??
    (input.attemptId === undefined
      ? `request-stalled:${input.mediaId}:${input.reason}`
      : `request-stalled:${input.attemptId}:${input.mediaId}`);
  const event = await tx.applicationEvent.upsert({
    where: { dedupeKey },
    create: {
      dedupeKey,
      mediaId: input.mediaId,
      kind: "request_stalled",
      payload: {
        mediaId: input.mediaId,
        reason: input.reason,
        ...(input.attemptId === undefined
          ? {}
          : { attemptId: input.attemptId }),
        mediaTitle: displayTitle,
        recoveryEpoch: epoch,
      },
    },
    update: {},
  });
  const [owners, requesters] = await Promise.all([
    tx.mediaUser.findMany({
      where: { role: "owner", restricted: false },
      include: { notificationPreference: true },
      orderBy: { id: "asc" },
    }),
    tx.mediaUser.findMany({
      where: {
        restricted: false,
        requests: {
          some: {
            mediaId: input.mediaId,
            ...effectiveRequestWhere,
            edition: "default",
          },
        },
      },
      include: { notificationPreference: true },
      orderBy: { id: "asc" },
    }),
  ]);
  const recipients = new Map<string, RecipientUser>();
  for (const user of [...owners, ...requesters]) recipients.set(user.id, user);
  await dispatchToRecipients(tx, {
    eventId: event.id,
    kind: "request_stalled",
    epoch,
    recipients: [...recipients.values()],
    rendered: {
      title: `${displayTitle} download is stalled`,
      body: `Acquisition stalled (${reasonText}). Media is searching for an alternative release, or you can pick one manually.`,
      href: `/media/${encodeURIComponent(input.mediaId)}`,
    },
  });
}
