import { z } from "zod";
import {
  allHouseholdInterestsReleased,
  type RequesterWatchContext,
} from "./requester-watch.ts";
import { eligibleRequester, isReadiness } from "./readiness.ts";
import type { Prisma } from "#generated/prisma/client.ts";
import type { CredentialCipher } from "#application/security.ts";
import type { MediaAutomationContext } from "#automation/context.ts";
import { messageBindingCurrent } from "./binding-current.ts";
import { assertBoundMediaCohort } from "#automation/retention/binding.ts";
import { retentionWarningCurrent } from "./retention-warning.ts";
import { personalTarget } from "./recipient.ts";
import { composeInterestCheck } from "./interest-check.ts";
import { retentionWarningText } from "./copy.ts";
import { householdRetentionState } from "#infrastructure/request-interest/protection.ts";
import { interventionCurrent } from "./intervention-policy.ts";
import {
  BatchSchema,
  itemCurrent,
  loadCurrentDeliveryMedia,
  sharedMessage,
  verificationMessage,
} from "./message-channels.ts";
import {
  composeSensibleMessage,
  composeSubtitleBatchMessage,
  SENSIBLE_EVENT_KINDS,
} from "./dispatch/compose.ts";

export const deliveryInclude = {
  event: true,
  user: { include: { notificationPreference: true } },
} satisfies Prisma.NotificationDeliveryInclude;
export type Delivery = Prisma.NotificationDeliveryGetPayload<{
  include: typeof deliveryInclude;
}>;
export type Message = {
  channel: "email" | "discord" | "discord_shared";
  recipient: string;
  subject: string;
  text: string;
};
type Context = {
  cipher: CredentialCipher;
  publicOrigin: string;
  onUnavailable?: (reason: string) => void;
} & RequesterWatchContext &
  Pick<
    MediaAutomationContext,
    "sharedAnnouncements" | "personalDiscordAvailable"
  >;

export function eventMediaIds(delivery: Delivery): string[] {
  const batch = BatchSchema.safeParse(delivery.event.payload);
  return batch.success
    ? batch.data.items.map((item) => item.mediaId)
    : delivery.event.mediaId === null
      ? []
      : [delivery.event.mediaId];
}

function unavailable(context: Context, reason: string): null {
  context.onUnavailable?.(reason);
  return null;
}

export async function composeMessage(
  tx: Prisma.TransactionClient,
  context: Context,
  delivery: Delivery,
): Promise<Message | null> {
  if (!(await messageBindingCurrent(tx, context, delivery)))
    return unavailable(context, "binding_not_current");
  if (delivery.channel === "discord_shared") {
    if (delivery.event.kind === "interest_check")
      return unavailable(context, "shared_channel_unsupported");
    return (
      (await sharedMessage(tx, context, delivery)) ??
      unavailable(context, "shared_announcement_unavailable")
    );
  }
  if (
    delivery.channel === "discord" &&
    (await context.personalDiscordAvailable?.()) !== true
  )
    return unavailable(context, "personal_discord_unavailable");
  return composePersonalMessage(tx, context, delivery);
}

async function composePersonalMessage(
  tx: Prisma.TransactionClient,
  context: Context,
  delivery: Delivery,
): Promise<Message | null> {
  if (delivery.event.kind === "interest_check")
    return (
      (await composeInterestCheck(tx, context.publicOrigin, delivery)) ??
      unavailable(context, "interest_check_no_longer_current")
    );
  if (delivery.event.kind === "email_verification")
    return (
      (await verificationMessage(tx, context, delivery)) ??
      unavailable(context, "email_verification_expired")
    );
  const target = personalTarget(delivery);
  if (target === null)
    return unavailable(context, "recipient_disabled_or_unverified");
  if (SENSIBLE_EVENT_KINDS.has(delivery.event.kind))
    return (
      (await composeSensibleMessage(
        tx,
        context.publicOrigin,
        delivery,
        target,
      )) ?? unavailable(context, "event_no_longer_eligible")
    );
  return delivery.event.kind === "retention_warning"
    ? warning(tx, context, delivery, target)
    : batchMessage(tx, context, delivery, target);
}

function batchSummary(
  titles: readonly string[],
  items: readonly { mediaId: string }[],
) {
  const title =
    titles.length === 0
      ? "Media"
      : titles.length === 1
        ? (titles[0] ?? "Media")
        : `${String(titles.length)} requested titles`;
  const path =
    titles.length === 1 && items.length === 1
      ? `/media/${encodeURIComponent(items[0]?.mediaId ?? "")}`
      : "/notifications";
  return { title, path };
}

async function batchMessage(
  tx: Prisma.TransactionClient,
  context: Context,
  delivery: Delivery,
  target: { channel: "email" | "discord"; recipient: string },
): Promise<Message | null> {
  const batch = BatchSchema.parse(delivery.event.payload);
  if (batch.ownerOnly && delivery.user.role !== "owner")
    return unavailable(context, "recipient_not_owner");
  const eligible = await eligibleTitles(tx, delivery, { batch });
  const titles = eligible.map((entry) => entry.title);
  if (!(await interventionCurrent(tx, delivery, batch, titles.length)))
    return unavailable(context, "intervention_no_longer_current");
  if (
    titles.length === 0 &&
    (!batch.ownerOnly || isReadiness(delivery.event.kind))
  )
    return unavailable(context, "no_eligible_ready_titles");
  if (delivery.event.kind === "subtitles_ready") {
    const formatted = composeSubtitleBatchMessage({
      payload: delivery.event.payload,
      eligibleMediaIds: new Set(eligible.map((entry) => entry.mediaId)),
      publicOrigin: context.publicOrigin,
      target,
    });
    if (formatted !== null) return formatted;
  }
  const description = descriptions[delivery.event.kind];
  if (description === undefined) throw new Error("Unknown notification kind");
  const { title, path } = batchSummary(titles, batch.items);
  return {
    ...target,
    subject: `Media: ${title.slice(0, 160)}`,
    text: `${title} ${description}.\n${titles
      .slice(0, 10)
      .map((value) => value.slice(0, 100))
      .join("\n")}\n${new URL(path, context.publicOrigin).toString()}`,
  };
}

async function eligibleTitles(
  tx: Prisma.TransactionClient,
  delivery: Delivery,
  input: {
    batch: z.infer<typeof BatchSchema>;
  },
): Promise<{ mediaId: string; title: string }[]> {
  const { batch } = input;
  const titles: { mediaId: string; title: string }[] = [];
  for (const item of batch.items) {
    const media = await loadCurrentDeliveryMedia(tx, item);
    if (media === null) continue;
    const subtitleLanguages = await eligibleRequester(tx, {
      ownerOnly: batch.ownerOnly,
      userId: delivery.userId,
      mediaId: item.mediaId,
      eventKind: delivery.event.kind,
      item,
    });
    if (subtitleLanguages === null) continue;
    if (
      !(await itemCurrent(tx, delivery.event.kind, {
        ...item,
        subtitleLanguages,
      }))
    )
      continue;
    titles.push({ mediaId: item.mediaId, title: media.title });
  }
  return titles;
}

const descriptions: Record<string, string> = {
  media_available: "is available in Plex",
  media_upgraded: "has been upgraded in Plex",
  subtitles_ready: "has requested subtitles ready",
  acquisition_failed: "needs attention",
  system_intervention: "needs owner attention",
  files_quarantined: "has moved to recoverable quarantine",
  files_purged: "has been removed",
};

async function warning(
  tx: Prisma.TransactionClient,
  context: Context,
  delivery: Delivery,
  target: { channel: "email" | "discord"; recipient: string },
): Promise<Message | null> {
  const { decisionId, generation } = z
    .object({ decisionId: z.string(), generation: z.number().int() })
    .parse(delivery.event.payload);
  const decision = await tx.retentionDecision.findUnique({
    where: { id: decisionId },
    include: {
      media: {
        include: {
          intents: { where: { edition: "default" } },
          holds: { where: { edition: "default" } },
        },
      },
    },
  });
  if (
    decision === null ||
    !retentionWarningCurrent(decision, {
      mediaId: delivery.event.mediaId,
      generation,
    })
  )
    return unavailable(context, "retention_warning_not_current");
  if (context.binding === undefined)
    return unavailable(context, "binding_not_current");
  await assertBoundMediaCohort(tx, context.binding.cohort);
  const household = await householdRetentionState(
    tx,
    decision.mediaId,
    "default",
  );
  if (
    household.reason !== null ||
    !household.recipients.some(
      (recipient) => recipient.userId === delivery.userId,
    ) ||
    !(await allHouseholdInterestsReleased(tx, context))
  )
    return unavailable(context, "retention_interest_still_active");
  const title = decision.media.title;
  return {
    ...target,
    subject: `Media: ${title.slice(0, 160)}`,
    text: retentionWarningText({
      title,
      owner: delivery.user.role === "owner",
      link: new URL(
        delivery.user.role === "owner" ? "/library" : "/requests",
        context.publicOrigin,
      ).toString(),
    }),
  };
}
