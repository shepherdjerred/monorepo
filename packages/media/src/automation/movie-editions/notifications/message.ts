import type { Prisma } from "#generated/prisma/client.ts";
import { managedRequestPlayback } from "#infrastructure/quality-guide/request-playback.ts";
import { playbackReadyForNotification } from "#automation/notifications/readiness.ts";
import type { NotificationContext } from "#automation/notifications/types.ts";
import { movieEditionDisplayLabel } from "#shared/movie-editions/registry.ts";
import type { MovieChoiceFreshness } from "#infrastructure/movie-editions/freshness.ts";
import { movieNoticeRecipient } from "./recipient.ts";
import {
  assertPreparedMovieNoticeV4,
  type MovieNoticeDelivery,
  type PreparedMovieNoticeV4,
} from "./authority.ts";

export async function composeMovieNoticeV4(
  tx: Prisma.TransactionClient,
  context: Pick<
    NotificationContext,
    "publicOrigin" | "personalDiscordAvailable"
  > & {
    movieNotice: PreparedMovieNoticeV4 | undefined;
    captureFreshness: ((guard: MovieChoiceFreshness) => void) | undefined;
  },
  delivery: MovieNoticeDelivery,
) {
  const prepared = context.movieNotice;
  if (prepared === undefined)
    throw new Error(
      "Movie notification requires its original invocation authority",
    );
  const current = await assertPreparedMovieNoticeV4(tx, delivery, prepared);
  context.captureFreshness?.(prepared.freshness);
  context.captureFreshness?.(current.freshness);
  const target = await personalTarget(context, delivery);
  if (target === null) return null;
  const { payload } = prepared;
  const coverage = await tx.assetCoverage.findUniqueOrThrow({
    where: {
      assetId_mediaId: {
        assetId: payload.asset.id,
        mediaId: payload.source.scope.mediaId,
      },
    },
    include: {
      asset: { include: { subtitles: { take: 101 } } },
      media: true,
      target: { select: { profile: { select: { rules: true } } } },
    },
  });
  prepared.budget.consume(1 + coverage.asset.subtitles.length);
  const { media, asset } = coverage;
  if (
    !coverage.current ||
    coverage.edition !== payload.source.scope.edition ||
    asset.version !== payload.asset.version ||
    asset.checksum !== payload.asset.checksum ||
    asset.subtitles.length > 100
  )
    return null;
  const playback = await managedRequestPlayback(
    tx,
    coverage.target.profile,
    {
      asset,
      epoch: payload.recoveryEpoch,
      subtitleLanguages: current.choice.request.subtitleLanguages,
      originalLanguage: media.originalLanguage,
    },
    prepared.budget,
  );
  if (!playbackReadyForNotification(prepared.payload.eventKind, playback))
    return null;
  const label = movieEditionDisplayLabel(prepared.payload.source.scope.edition);
  const description =
    prepared.payload.eventKind === "media_available"
      ? "is available in Plex"
      : prepared.payload.eventKind === "media_upgraded"
        ? "has been upgraded in Plex"
        : "has requested subtitles ready";
  prepared.freshness.assertActive();
  current.freshness.assertActive();
  const prefix = "Media: ";
  const suffix = ` (${label})`;
  return {
    ...target,
    subject: `${prefix}${media.title.slice(0, 160 - prefix.length - suffix.length)}${suffix}`,
    text: `${media.title} (${label}) ${description}.\n${new URL(`/media/${encodeURIComponent(media.id)}`, context.publicOrigin).toString()}`,
  };
}

async function personalTarget(
  context: Pick<NotificationContext, "personalDiscordAvailable">,
  delivery: MovieNoticeDelivery,
): Promise<{ channel: "email" | "discord"; recipient: string } | null> {
  const preference = delivery.user.notificationPreference;
  return preference === null ||
    delivery.user.restricted ||
    (delivery.event.kind === "media_upgraded" && !preference.upgrades)
    ? null
    : movieNoticeRecipient(context, delivery, preference);
}
