import { z } from "zod";
import { hasPendingSeriesPackPublicationV1 } from "#infrastructure/acquisition-identity/series-pack/publication/fence.ts";
import type { MovieChoiceAccess } from "#infrastructure/movie-editions/access.ts";
import {
  allHouseholdInterestsReleased,
  type RequesterWatchContext,
} from "./requester-watch.ts";
import { eligibleRequester, isReadiness } from "./readiness.ts";
import { defaultIntent } from "#shared/editions/scope.ts";
import type { Prisma } from "#generated/prisma/client.ts";
import type { CredentialCipher } from "#application/security.ts";
import type { MediaAutomationContext } from "#automation/context.ts";
import {
  OwnerHealthSchema,
  ownerHealthDescriptions,
} from "#shared/notification-authority.ts";
import { subtitleAccepted } from "#domain/subtitle-quality.ts";
import {
  currentSubtitleWork,
  subtitleTargetsReady,
} from "#automation/subtitles/authority.ts";
import { messageBindingCurrent } from "./binding-current.ts";
import { assertBoundMediaCohort } from "#automation/retention/binding.ts";
import { assertRetentionPlexProjection } from "#infrastructure/plex-binding/retention.ts";
import { readMovieNoticeV4 } from "#shared/movie-editions/notifications-v4.ts";
import { composeMovieNoticeV4 } from "#automation/movie-editions/notifications/message.ts";
import type { PreparedMovieNoticeV4 } from "#automation/movie-editions/notifications/authority.ts";
import {
  readMovieRetentionWarningV4,
  movieRetentionWarningMatches,
} from "#shared/movie-editions/retention-v4.ts";
import { movieEditionDisplayLabel } from "#shared/movie-editions/registry.ts";
import { retentionWarningCurrent } from "./retention-warning.ts";
import { readMovieRemovalNoticeV4 } from "#shared/movie-editions/removal-v4.ts";
import { composeMovieRemovalNoticeV4 } from "#automation/movie-editions/notifications/removal-message.ts";
import type { PreparedMovieRemovalNoticeV4 } from "#automation/movie-editions/notifications/removal-authority.ts";
import { readMovieInterventionNoticeV4 } from "#shared/movie-editions/intervention/v4.ts";
import { composeMovieInterventionV4 } from "#automation/movie-editions/notifications/intervention/message.ts";
import type { PreparedMovieInterventionV4 } from "#automation/movie-editions/notifications/intervention/authority.ts";
import { personalTarget } from "./recipient.ts";
import { composeInterestCheck } from "./interest-check.ts";
import { retentionWarningText } from "./copy.ts";
import { householdRetentionState } from "#infrastructure/request-interest/protection.ts";
import { interventionCurrent } from "./intervention-policy.ts";

export const ItemSchema = z.object({
  mediaId: z.string(),
  generation: z.number().int(),
  assetId: z.string().optional(),
  assetVersion: z.number().int().optional(),
  assetChecksum: z.string().optional(),
  subtitleId: z.string().optional(),
  language: z.string().optional(),
  decisionId: z.string().optional(),
});
export const BatchSchema = z.object({
  items: z.array(ItemSchema).max(1000),
  ownerOnly: z.boolean(),
  recoveryEpoch: z.number().int(),
  operationId: z.string().optional(),
});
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
  movieNotice?: PreparedMovieNoticeV4 | undefined;
  movieRemoval?: PreparedMovieRemovalNoticeV4;
  movieIntervention?: PreparedMovieInterventionV4;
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
  if (readMovieInterventionNoticeV4(delivery.event.payload) !== null)
    return composeMovieInterventionV4(tx, context, delivery);
  if (readMovieRemovalNoticeV4(delivery.event.payload) !== null)
    return composeMovieRemovalNoticeV4(tx, context, delivery);
  if (readMovieNoticeV4(delivery.event.payload) !== null)
    return composeMovieNoticeV4(
      tx,
      {
        ...context,
        movieNotice: context.movieNotice,
        captureFreshness: context.captureFreshness,
      },
      delivery,
    );
  if (!(await messageBindingCurrent(tx, context, delivery))) return null;
  if (delivery.channel === "discord_shared")
    return delivery.event.kind === "interest_check"
      ? null
      : sharedMessage(tx, context, delivery);
  if (
    delivery.channel === "discord" &&
    (await context.personalDiscordAvailable?.()) !== true
  )
    return null;
  if (delivery.event.kind === "interest_check")
    return composeInterestCheck(tx, context.publicOrigin, delivery);
  if (delivery.event.kind === "email_verification")
    return verification(tx, context, delivery);
  const target = personalTarget(delivery);
  if (target === null) return null;
  if (delivery.event.kind === "owner_health") {
    const proof = OwnerHealthSchema.parse(delivery.event.payload);
    return {
      ...target,
      subject: "Media automation needs owner attention",
      text: `${ownerHealthDescriptions[proof.reason]}\nReview recovery protections before resuming automation; opening this page does not restore writer or storage authority.\n${new URL("/recovery", context.publicOrigin).toString()}`,
    };
  }
  return delivery.event.kind === "retention_warning"
    ? warning(tx, context, delivery, target)
    : batchMessage(tx, context, delivery, target);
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
  const titles = await eligibleTitles(tx, delivery, {
    batch,
    movieAccess: context.movieAccess,
    captureFreshness: context.captureFreshness,
  });
  if (!(await interventionCurrent(tx, delivery, batch, titles.length)))
    return null;
  if (
    titles.length === 0 &&
    (!batch.ownerOnly || isReadiness(delivery.event.kind))
  )
    return null;
  const description = descriptions[delivery.event.kind];
  if (description === undefined) throw new Error("Unknown notification kind");
  const title =
    titles.length === 0
      ? "Media"
      : titles.length === 1
        ? (titles[0] ?? "Media")
        : `${String(titles.length)} requested titles`;
  const path =
    titles.length === 1 && batch.items.length === 1
      ? `/media/${encodeURIComponent(batch.items[0]?.mediaId ?? "")}`
      : "/notifications";
  return {
    ...target,
    subject: `Media: ${title.slice(0, 160)}`,
    text: `${title} ${description}.\n${titles
      .slice(0, 10)
      .map((value) => value.slice(0, 100))
      .join("\n")}\n${new URL(path, context.publicOrigin).toString()}`,
  };
}

async function loadCurrentDeliveryMedia(
  tx: Prisma.TransactionClient,
  item: { mediaId: string; generation: number },
  recoveryEpoch: number,
) {
  const media = await tx.mediaItem.findUniqueOrThrow({
    where: { id: item.mediaId },
    include: { intents: { where: { edition: "default" } } },
  });
  const intent = defaultIntent(media.intents);
  return intent?.generation === item.generation &&
    intent.automationEpoch === recoveryEpoch
    ? media
    : null;
}

async function eligibleTitles(
  tx: Prisma.TransactionClient,
  delivery: Delivery,
  input: {
    batch: z.infer<typeof BatchSchema>;
    movieAccess: MovieChoiceAccess | undefined;
    captureFreshness: Context["captureFreshness"];
  },
): Promise<string[]> {
  const { batch } = input;
  const titles: string[] = [];
  for (const item of batch.items) {
    const media = await loadCurrentDeliveryMedia(
      tx,
      item,
      delivery.recoveryEpoch,
    );
    if (
      media === null ||
      !(await eligibleRequester(tx, {
        ownerOnly: batch.ownerOnly,
        userId: delivery.userId,
        mediaId: item.mediaId,
        mediaKind: media.kind,
        eventKind: delivery.event.kind,
        item,
        movieAccess: input.movieAccess,
        captureFreshness: input.captureFreshness,
      })) ||
      !(await itemCurrent(
        tx,
        delivery.event.kind,
        item,
        delivery.recoveryEpoch,
      ))
    )
      continue;
    titles.push(media.title);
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

async function sharedMessage(
  tx: Prisma.TransactionClient,
  context: Context,
  delivery: Delivery,
): Promise<Message | null> {
  if (
    !["media_available", "media_upgraded"].includes(delivery.event.kind) ||
    delivery.user.role !== "owner"
  )
    return null;
  const settings = await context.sharedAnnouncements?.();
  if (
    settings?.enabled !== true ||
    !settings.available ||
    settings.channelId === "" ||
    (delivery.event.kind === "media_upgraded" && !settings.upgrades)
  )
    return null;
  const batch = BatchSchema.extend({ channelId: z.string() }).parse(
    delivery.event.payload,
  );
  if (
    batch.channelId !== settings.channelId ||
    batch.recoveryEpoch !== delivery.recoveryEpoch
  )
    return null;
  const titles: string[] = [];
  for (const item of batch.items) {
    const media = await loadCurrentDeliveryMedia(
      tx,
      item,
      delivery.recoveryEpoch,
    );
    if (
      media !== null &&
      (await itemCurrent(tx, delivery.event.kind, item, delivery.recoveryEpoch))
    )
      titles.push(media.title);
  }
  if (titles.length === 0) return null;
  return {
    channel: "discord_shared",
    recipient: settings.channelId,
    subject:
      delivery.event.kind === "media_upgraded"
        ? "Plex library upgrades"
        : "New in Plex",
    text: `${String(titles.length)} title(s):\n${titles
      .slice(0, 10)
      .map((title) => title.slice(0, 100))
      .join("\n")}`,
  };
}

async function itemCurrent(
  tx: Prisma.TransactionClient,
  kind: string,
  item: z.infer<typeof ItemSchema>,
  epoch: number,
): Promise<boolean> {
  if (["media_available", "media_upgraded", "subtitles_ready"].includes(kind)) {
    return publishedItemCurrent(tx, kind, item, epoch);
  }
  if (kind === "files_quarantined" || kind === "files_purged") {
    const decision = await tx.retentionDecision.findUnique({
      where: { id: item.decisionId ?? "" },
    });
    return (
      decision?.edition === "default" &&
      decision.state === (kind === "files_purged" ? "purged" : "quarantined")
    );
  }
  return true;
}

async function publishedItemCurrent(
  tx: Prisma.TransactionClient,
  kind: string,
  item: z.infer<typeof ItemSchema>,
  epoch: number,
): Promise<boolean> {
  if (
    await hasPendingSeriesPackPublicationV1(tx, {
      mediaIds: [item.mediaId],
    })
  )
    return false;
  if (
    item.assetId === undefined ||
    item.assetVersion === undefined ||
    item.assetChecksum === undefined
  )
    return false;
  const coverage = await tx.assetCoverage.findUnique({
    where: {
      assetId_mediaId: { assetId: item.assetId, mediaId: item.mediaId },
    },
    include: { asset: true, media: true },
  });
  if (
    coverage?.current !== true ||
    coverage.edition !== "default" ||
    coverage.asset.edition !== "default" ||
    coverage.media.availability !== "available" ||
    coverage.asset.state !== "published" ||
    coverage.asset.ownershipEpoch !== epoch ||
    coverage.asset.plexPublishedAt === null ||
    coverage.asset.version !== item.assetVersion ||
    coverage.asset.checksum !== item.assetChecksum
  )
    return false;
  if (kind === "subtitles_ready") {
    const work = await currentSubtitleWork(tx, coverage.asset.id, epoch);
    if (!subtitleTargetsReady(work, epoch)) return false;
    const subtitle = await tx.subtitleAsset.findUnique({
      where: { id: item.subtitleId ?? "" },
    });
    return (
      subtitle !== null &&
      item.language !== undefined &&
      subtitleAccepted({
        subtitle,
        asset: coverage.asset,
        epoch,
        target: { language: item.language },
      })
    );
  }
  return true;
}

async function warning(
  tx: Prisma.TransactionClient,
  context: Context,
  delivery: Delivery,
  target: { channel: "email" | "discord"; recipient: string },
): Promise<Message | null> {
  const scoped = readMovieRetentionWarningV4(delivery.event.payload);
  const edition = scoped?.scope.edition ?? "default";
  const { decisionId, generation } = z
    .object({ decisionId: z.string(), generation: z.number().int() })
    .parse(delivery.event.payload);
  const decision = await tx.retentionDecision.findUnique({
    where: { id: decisionId },
    include: {
      media: {
        include: {
          intents: { where: { edition } },
          holds: { where: { edition } },
        },
      },
    },
  });
  if (
    decision === null ||
    !retentionWarningCurrent(decision, {
      mediaId: delivery.event.mediaId,
      edition,
      generation,
      epoch: delivery.recoveryEpoch,
    })
  )
    return null;
  if (
    scoped !== null &&
    !movieRetentionWarningMatches(scoped, {
      decision,
      recoveryEpoch: delivery.recoveryEpoch,
      eventId: delivery.event.id,
      scope: context.binding?.cohort.movieScope,
    })
  )
    return null;
  if (context.binding === undefined) return null;
  const binding = await assertBoundMediaCohort(
    tx,
    context.binding.cohort,
    context.binding.freshness,
  );
  await assertRetentionPlexProjection(
    tx,
    { decisionId: decision.id, ...binding },
    context.binding.freshness,
    context.binding.budget,
  );
  const household = await householdRetentionState(
    tx,
    decision.mediaId,
    edition,
  );
  if (
    household.reason !== null ||
    !household.recipients.some(
      (recipient) => recipient.userId === delivery.userId,
    ) ||
    !(await allHouseholdInterestsReleased(tx, context))
  )
    return null;
  const title =
    scoped === null
      ? decision.media.title
      : `${decision.media.title} (${movieEditionDisplayLabel(edition)})`;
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

async function verification(
  tx: Prisma.TransactionClient,
  context: Context,
  delivery: Delivery,
): Promise<Message | null> {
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
    channel: "email",
    recipient: record.email,
    subject: "Verify your Media email",
    text: `Verify this address while signed in to Media: ${url.toString()}`,
  };
}
