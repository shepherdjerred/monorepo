import { z } from "zod";
import {
  allHouseholdInterestsReleased,
  type RequesterWatchContext,
} from "./requester-watch.ts";
import { eligibleRequester, isReadiness } from "./readiness.ts";
import type { Prisma } from "#generated/prisma/client.ts";
import type { CredentialCipher } from "#application/security.ts";
import type { MediaAutomationContext } from "#automation/context.ts";
import {
  OwnerHealthSchema,
  ownerHealthDescriptions,
} from "#shared/notification-authority.ts";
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

export async function composeMessage(
  tx: Prisma.TransactionClient,
  context: Context,
  delivery: Delivery,
): Promise<Message | null> {
  if (!(await messageBindingCurrent(tx, context, delivery))) {
    context.onUnavailable?.("binding_not_current");
    return null;
  }
  if (delivery.channel === "discord_shared")
    return delivery.event.kind === "interest_check"
      ? null
      : sharedMessage(tx, context, delivery);
  if (
    delivery.channel === "discord" &&
    (await context.personalDiscordAvailable?.()) !== true
  ) {
    context.onUnavailable?.("personal_discord_unavailable");
    return null;
  }
  return composePersonalMessage(tx, context, delivery);
}

async function composePersonalMessage(
  tx: Prisma.TransactionClient,
  context: Context,
  delivery: Delivery,
): Promise<Message | null> {
  if (delivery.event.kind === "interest_check")
    return composeInterestCheck(tx, context.publicOrigin, delivery);
  if (delivery.event.kind === "email_verification")
    return verificationMessage(tx, context, delivery);
  const target = personalTarget(delivery);
  if (target === null) {
    context.onUnavailable?.("recipient_disabled_or_unverified");
    return null;
  }
  if (delivery.event.kind === "owner_health") {
    const proof = OwnerHealthSchema.parse(delivery.event.payload);
    return {
      ...target,
      subject: "Media automation needs owner attention",
      text: `${ownerHealthDescriptions[proof.reason]}\nReview system status in Manage before resuming automation.\n${new URL("/manage", context.publicOrigin).toString()}`,
    };
  }
  if (SENSIBLE_EVENT_KINDS.has(delivery.event.kind)) {
    return composeSensibleMessage(tx, context.publicOrigin, delivery, target);
  }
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
  if (
    batch.recoveryEpoch !== delivery.recoveryEpoch ||
    (batch.ownerOnly && delivery.user.role !== "owner")
  )
    return null;
  const eligible = await eligibleTitles(tx, delivery, { batch });
  const titles = eligible.map((entry) => entry.title);
  if (!(await interventionCurrent(tx, delivery, batch, titles.length)))
    return null;
  if (
    titles.length === 0 &&
    (!batch.ownerOnly || isReadiness(delivery.event.kind))
  ) {
    context.onUnavailable?.("no_eligible_ready_titles");
    return null;
  }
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
    const media = await loadCurrentDeliveryMedia(
      tx,
      item,
      delivery.recoveryEpoch,
    );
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
      !(await itemCurrent(
        tx,
        delivery.event.kind,
        { ...item, subtitleLanguages },
        delivery.recoveryEpoch,
      ))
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
      epoch: delivery.recoveryEpoch,
    })
  )
    return null;
  if (context.binding === undefined) return null;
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
    return null;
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
