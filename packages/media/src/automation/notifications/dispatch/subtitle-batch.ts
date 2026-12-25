import { z } from "zod";
import type { Prisma } from "#generated/prisma/client.ts";
import { ItemSchema } from "#automation/notifications/readiness.ts";
import {
  enqueueExternalChannelDeliveries,
  upsertInAppDelivery,
  type InAppRender,
} from "./in-app.ts";
import type { EffectiveNotificationPreference } from "./preferences.ts";
import {
  formatSubtitleBatchMessage,
  mergeBatchEpisodes,
  mergeSubtitleItems,
  SubtitleSeasonBatchSchema,
  type SubtitleBatchEpisode,
  type SubtitleNotificationItem,
  type SubtitleSeasonBatch,
} from "./subtitle-batch-format.ts";

/** Window within which episode subtitles for the same season coalesce. */
export const SUBTITLE_BATCH_WINDOW_MS = 60_000;

type SeasonGroup = {
  seriesId: string;
  seriesTitle: string;
  seasonNumber: number;
  items: SubtitleNotificationItem[];
  episodes: SubtitleBatchEpisode[];
};

const ExistingPayloadSchema = z.object({
  items: z.array(ItemSchema),
  ownerOnly: z.boolean(),
  recoveryEpoch: z.number().int(),
  seasonBatch: SubtitleSeasonBatchSchema,
});

async function partitionBySeason(
  tx: Prisma.TransactionClient,
  items: readonly SubtitleNotificationItem[],
): Promise<{
  groups: SeasonGroup[];
  standalone: SubtitleNotificationItem[];
}> {
  const mediaIds = [...new Set(items.map((item) => item.mediaId))];
  const mediaRows = await tx.mediaItem.findMany({
    where: { id: { in: mediaIds } },
    select: {
      id: true,
      kind: true,
      title: true,
      seasonNumber: true,
      episodeNumber: true,
      parent: {
        select: {
          id: true,
          kind: true,
          title: true,
          seasonNumber: true,
          parent: { select: { id: true, title: true } },
        },
      },
    },
  });
  const byId = new Map(mediaRows.map((row) => [row.id, row]));
  const groups = new Map<string, SeasonGroup>();
  const standalone: SubtitleNotificationItem[] = [];
  for (const item of items) {
    const media = byId.get(item.mediaId);
    const parent = media?.kind === "episode" ? media.parent : null;
    const series = parent?.kind === "season" ? parent.parent : parent;
    if (media === undefined || parent === null || series === null) {
      standalone.push(item);
      continue;
    }
    const seasonNumber = media.seasonNumber ?? parent.seasonNumber ?? 1;
    const groupKey = `${series.id}:s${String(seasonNumber)}`;
    const group = groups.get(groupKey) ?? {
      seriesId: series.id,
      seriesTitle: series.title,
      seasonNumber,
      items: [],
      episodes: [],
    };
    group.items.push(item);
    group.episodes.push({
      mediaId: media.id,
      episodeNumber: media.episodeNumber,
      title: media.title,
    });
    groups.set(groupKey, group);
  }
  return { groups: [...groups.values()], standalone };
}

async function enqueueBatchChannels(
  tx: Prisma.TransactionClient,
  input: {
    eventId: string;
    userId: string;
    epoch: number;
    preference: EffectiveNotificationPreference;
    rendered: InAppRender;
    availableAt: Date;
    now: Date;
    refreshInApp: boolean;
  },
): Promise<void> {
  if (input.preference.inAppEnabled) {
    await upsertInAppDelivery(tx, {
      eventId: input.eventId,
      userId: input.userId,
      epoch: input.epoch,
      rendered: input.rendered,
      now: input.now,
      refreshOnUpdate: input.refreshInApp,
    });
  }
  await enqueueExternalChannelDeliveries(tx, {
    eventId: input.eventId,
    kind: "subtitles_ready",
    userId: input.userId,
    epoch: input.epoch,
    preference: input.preference,
    availableAt: input.availableAt,
  });
}

async function coalesceIntoExistingBatch(
  tx: Prisma.TransactionClient,
  input: {
    prefix: string;
    group: SeasonGroup;
    userId: string;
    epoch: number;
    preference: EffectiveNotificationPreference;
    now: Date;
    windowStart: Date;
  },
): Promise<boolean> {
  const existing = await tx.applicationEvent.findFirst({
    where: {
      kind: "subtitles_ready",
      dedupeKey: { startsWith: input.prefix },
      createdAt: { gte: input.windowStart },
      notifications: {
        none: {
          channel: { in: ["email", "discord"] },
          state: { not: "pending" },
        },
      },
    },
    orderBy: { createdAt: "desc" },
  });
  if (existing === null) return false;
  const parsed = ExistingPayloadSchema.safeParse(existing.payload);
  if (!parsed.success) return false;
  const mergedItems = mergeSubtitleItems(parsed.data.items, input.group.items);
  const mergedBatch: SubtitleSeasonBatch = {
    ...parsed.data.seasonBatch,
    episodes: mergeBatchEpisodes(
      parsed.data.seasonBatch.episodes,
      input.group.episodes,
    ),
  };
  await tx.applicationEvent.update({
    where: { id: existing.id },
    data: {
      payload: {
        ...parsed.data,
        items: mergedItems,
        seasonBatch: mergedBatch,
      },
    },
  });
  await enqueueBatchChannels(tx, {
    eventId: existing.id,
    userId: input.userId,
    epoch: input.epoch,
    preference: input.preference,
    rendered: formatSubtitleBatchMessage(mergedBatch),
    availableAt: new Date(
      existing.createdAt.getTime() + SUBTITLE_BATCH_WINDOW_MS,
    ),
    now: input.now,
    refreshInApp: true,
  });
  return true;
}

/**
 * Coalesce `subtitles_ready` notifications for episodes of the same
 * `(seriesId, seasonNumber)` arriving within 60 seconds into a single
 * `ApplicationEvent` and single set of channel deliveries.
 * Returns any non-episode items (e.g. movies) for standard handling.
 */
export async function queueSeasonBatchedSubtitles(
  tx: Prisma.TransactionClient,
  input: {
    key: string;
    epoch: number;
    userId: string;
    preference: EffectiveNotificationPreference;
    items: readonly SubtitleNotificationItem[];
    now?: Date;
  },
): Promise<SubtitleNotificationItem[]> {
  const now = input.now ?? new Date();
  const { groups, standalone } = await partitionBySeason(tx, input.items);
  const windowStart = new Date(now.getTime() - SUBTITLE_BATCH_WINDOW_MS);
  for (const group of groups) {
    const prefix = `subtitle-batch:${group.seriesId}:s${String(group.seasonNumber)}:recipient:${input.userId}:epoch:${String(input.epoch)}:`;
    const merged = await coalesceIntoExistingBatch(tx, {
      prefix,
      group,
      userId: input.userId,
      epoch: input.epoch,
      preference: input.preference,
      now,
      windowStart,
    });
    if (merged) continue;
    const batch: SubtitleSeasonBatch = {
      seriesId: group.seriesId,
      seriesTitle: group.seriesTitle,
      seasonNumber: group.seasonNumber,
      episodes: mergeBatchEpisodes([], group.episodes),
    };
    const mergedItems = mergeSubtitleItems([], group.items);
    const event = await tx.applicationEvent.upsert({
      where: { dedupeKey: `${prefix}${input.key}` },
      create: {
        dedupeKey: `${prefix}${input.key}`,
        mediaId: mergedItems[0]?.mediaId ?? null,
        kind: "subtitles_ready",
        createdAt: now,
        payload: {
          items: mergedItems,
          ownerOnly: false,
          recoveryEpoch: input.epoch,
          seasonBatch: batch,
        },
      },
      update: {},
    });
    await enqueueBatchChannels(tx, {
      eventId: event.id,
      userId: input.userId,
      epoch: input.epoch,
      preference: input.preference,
      rendered: formatSubtitleBatchMessage(batch),
      availableAt: new Date(now.getTime() + SUBTITLE_BATCH_WINDOW_MS),
      now,
      refreshInApp: false,
    });
  }
  return standalone;
}
