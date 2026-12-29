import type { Prisma } from "#generated/prisma/client.ts";
import type { EffectiveNotificationPreference } from "./preferences.ts";

export type InAppRender = {
  title: string;
  body: string | null;
  href: string;
};

export async function queueDeliveryWithDelay(
  tx: Prisma.TransactionClient,
  input: {
    notificationId: string;
    userId: string;
    key: string;
    availableAt?: Date;
  },
): Promise<void> {
  const operationId = crypto.randomUUID();
  const payload = {
    operationId,
    kind: "deliver_notification",
    notificationId: input.notificationId,
  };
  await tx.operation.upsert({
    where: { idempotencyKey: input.key },
    update: {},
    create: {
      id: operationId,
      idempotencyKey: input.key,
      userId: input.userId,
      kind: "deliver_notification",
      targetId: input.notificationId,
      payload,
      outbox: {
        create: {
          kind: "deliver_notification",
          payload,
          ...(input.availableAt === undefined
            ? {}
            : { availableAt: input.availableAt }),
        },
      },
    },
  });
}

export async function upsertInAppDelivery(
  tx: Prisma.TransactionClient,
  input: {
    eventId: string;
    userId: string;
    rendered: InAppRender;
    now?: Date;
    refreshOnUpdate?: boolean;
  },
) {
  const now = input.now ?? new Date();
  const updateData: Prisma.NotificationDeliveryUpdateInput =
    input.refreshOnUpdate === true
      ? {
          title: input.rendered.title,
          body: input.rendered.body,
          href: input.rendered.href,
          readAt: null,
          providerStatus: null,
          acceptedAt: now,
          version: { increment: 1 },
        }
      : {};
  return tx.notificationDelivery.upsert({
    where: {
      eventId_userId_channel: {
        eventId: input.eventId,
        userId: input.userId,
        channel: "in_app",
      },
    },
    create: {
      eventId: input.eventId,
      userId: input.userId,
      channel: "in_app",
      state: "accepted",
      acceptedAt: now,
      readAt: null,
      title: input.rendered.title,
      body: input.rendered.body,
      href: input.rendered.href,
    },
    update: updateData,
  });
}

const LIFECYCLE_TITLES: Record<string, (subject: string) => string> = {
  media_available: (subject) => `${subject} is ready to watch`,
  media_upgraded: (subject) => `A better version of ${subject} arrived`,
  subtitles_ready: (subject) => `${subject} has requested subtitles ready`,
  files_quarantined: (subject) =>
    `${subject} was removed and can still be restored`,
  files_purged: (subject) => `${subject} was removed for good`,
  acquisition_failed: (subject) => `Media could not get ${subject}`,
  system_intervention: (subject) => `${subject} needs owner attention`,
};

/** Problems Media reports to the owner, one per title or operation. */
const OWNER_PROBLEMS = ["system_intervention", "request_stalled"];
const WINDOW_MS = 60 * 60_000;

/** Minimum interval between external owner alerts for the same reason. */
export const INTERVENTION_COOLDOWN_MS = 6 * 60 * 60_000;

/** How many problem messages one person gets by email or Discord in an hour. */
export const OWNER_PROBLEMS_PER_HOUR = 5;

type ExternalRecipient = {
  restricted: boolean;
  email: string | null;
  emailVerifiedAt: Date | null;
  discordId: string | null;
};

/** Gate external channels on account standing and verified destination identity. */
export function externalChannelPreference(
  preference: EffectiveNotificationPreference,
  recipient: ExternalRecipient,
): EffectiveNotificationPreference {
  return {
    ...preference,
    emailEnabled:
      !recipient.restricted &&
      preference.emailEnabled &&
      recipient.email !== null &&
      recipient.emailVerifiedAt !== null,
    discordEnabled:
      !recipient.restricted &&
      preference.discordEnabled &&
      recipient.discordId !== null,
  };
}

/**
 * Whether a message may also go out by email or Discord. One cause can affect
 * hundreds of titles at once, and a message for each buries the inbox. Every
 * problem past the limit is still listed in Media.
 */
async function mayLeaveMedia(
  tx: Prisma.TransactionClient,
  input: {
    eventId: string;
    kind: string;
    userId: string;
    channel: string;
    now: Date;
    cooldownReason?: string | undefined;
  },
): Promise<boolean> {
  if (!OWNER_PROBLEMS.includes(input.kind)) return true;
  if (input.cooldownReason !== undefined) {
    const cooled = await tx.notificationDelivery.count({
      where: {
        userId: input.userId,
        channel: input.channel,
        eventId: { not: input.eventId },
        createdAt: {
          gt: new Date(input.now.getTime() - INTERVENTION_COOLDOWN_MS),
        },
        event: {
          kind: input.kind,
          payload: {
            path: ["interventionReason"],
            equals: input.cooldownReason,
          },
        },
      },
    });
    if (cooled > 0) return false;
  }
  const recent = await tx.notificationDelivery.count({
    where: {
      userId: input.userId,
      channel: input.channel,
      eventId: { not: input.eventId },
      createdAt: { gt: new Date(input.now.getTime() - WINDOW_MS) },
      event: { kind: { in: OWNER_PROBLEMS } },
    },
  });
  return recent < OWNER_PROBLEMS_PER_HOUR;
}

export async function enqueueExternalChannelDeliveries(
  tx: Prisma.TransactionClient,
  input: {
    eventId: string;
    kind: string;
    userId: string;
    preference: EffectiveNotificationPreference;
    recipient?: ExternalRecipient;
    availableAt?: Date;
    now?: Date;
    cooldownReason?: string;
  },
): Promise<void> {
  const effective =
    input.recipient === undefined
      ? input.preference
      : externalChannelPreference(input.preference, input.recipient);
  const externalChannels = [
    effective.emailEnabled ? "email" : null,
    effective.discordEnabled ? "discord" : null,
  ].filter((value) => value !== null);
  const { eventId, kind, userId, cooldownReason, now = new Date() } = input;
  for (const channel of externalChannels) {
    if (
      !(await mayLeaveMedia(tx, {
        eventId,
        kind,
        userId,
        channel,
        now,
        cooldownReason,
      }))
    )
      continue;
    const delivery = await tx.notificationDelivery.upsert({
      where: {
        eventId_userId_channel: {
          eventId: input.eventId,
          userId: input.userId,
          channel,
        },
      },
      create: {
        eventId: input.eventId,
        userId: input.userId,
        channel,
        state: "pending",
        ...(input.now === undefined ? {} : { createdAt: input.now }),
      },
      update: {},
    });
    await queueDeliveryWithDelay(tx, {
      notificationId: delivery.id,
      userId: input.userId,
      key: `notification:${delivery.id}`,
      ...(input.availableAt === undefined
        ? {}
        : { availableAt: input.availableAt }),
    });
  }
}

export function formatMediaSubject(media: {
  kind: string;
  title: string;
  seasonNumber: number | null;
  episodeNumber: number | null;
  parent: {
    kind: string;
    title: string;
    seasonNumber: number | null;
    parent: { title: string } | null;
  } | null;
}): string {
  if (media.kind !== "episode") return media.title;
  const seriesTitle =
    media.parent?.kind === "season"
      ? (media.parent.parent?.title ?? media.parent.title)
      : (media.parent?.title ?? null);
  const season = media.seasonNumber ?? media.parent?.seasonNumber ?? null;
  if (seriesTitle !== null && season !== null && media.episodeNumber !== null) {
    const code = `S${String(season).padStart(2, "0")}E${String(media.episodeNumber).padStart(2, "0")}`;
    return `${seriesTitle} ${code}`;
  }
  return seriesTitle === null ? media.title : `${seriesTitle} — ${media.title}`;
}

export async function enqueueChunkDeliveries(
  tx: Prisma.TransactionClient,
  input: {
    eventId: string;
    kind: string;
    mediaIds: readonly string[];
    userId: string;
    preference: EffectiveNotificationPreference;
    recipient?: ExternalRecipient;
    now?: Date;
    cooldownReason?: string;
  },
): Promise<void> {
  if (input.preference.inAppEnabled) {
    await upsertInAppDelivery(tx, {
      eventId: input.eventId,
      userId: input.userId,
      rendered: await renderLifecycleInApp(tx, {
        kind: input.kind,
        mediaIds: input.mediaIds,
      }),
      ...(input.now === undefined ? {} : { now: input.now }),
    });
  }
  await enqueueExternalChannelDeliveries(tx, {
    eventId: input.eventId,
    kind: input.kind,
    userId: input.userId,
    preference: input.preference,
    ...(input.recipient === undefined ? {} : { recipient: input.recipient }),
    ...(input.now === undefined ? {} : { now: input.now }),
    ...(input.cooldownReason === undefined
      ? {}
      : { cooldownReason: input.cooldownReason }),
  });
}

export async function renderLifecycleInApp(
  tx: Prisma.TransactionClient,
  input: { kind: string; mediaIds: readonly string[] },
): Promise<InAppRender> {
  const uniqueIds = [...new Set(input.mediaIds)];
  const rows =
    uniqueIds.length === 0
      ? []
      : await tx.mediaItem.findMany({
          where: { id: { in: uniqueIds.slice(0, 10) } },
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
  const byId = new Map(rows.map((row) => [row.id, row]));
  const subjects = uniqueIds
    .slice(0, 10)
    .map((id) => byId.get(id))
    .filter((row) => row !== undefined)
    .map((row) => formatMediaSubject(row));
  const summary =
    subjects.length === 0
      ? "Media"
      : uniqueIds.length === 1
        ? (subjects[0] ?? "Media")
        : `${String(uniqueIds.length)} requested titles`;
  const template = LIFECYCLE_TITLES[input.kind];
  const title =
    template === undefined ? `${summary} updated` : template(summary);
  const body = uniqueIds.length > 1 ? subjects.slice(0, 5).join(", ") : null;
  const firstId = uniqueIds[0];
  const href =
    input.kind === "system_intervention"
      ? "/manage"
      : firstId !== undefined && uniqueIds.length === 1
        ? `/media/${encodeURIComponent(firstId)}`
        : "/notifications";
  return { title, body, href };
}
