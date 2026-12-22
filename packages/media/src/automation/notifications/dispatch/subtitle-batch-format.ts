import { z } from "zod";
import type { ItemSchema } from "#automation/notifications/readiness.ts";
import type { InAppRender } from "./in-app.ts";

export const SubtitleBatchEpisodeSchema = z.object({
  mediaId: z.string(),
  episodeNumber: z.number().int().nullable(),
  title: z.string(),
});

export const SubtitleSeasonBatchSchema = z.object({
  seriesId: z.string(),
  seriesTitle: z.string(),
  seasonNumber: z.number().int(),
  episodes: z.array(SubtitleBatchEpisodeSchema),
});

export type SubtitleBatchEpisode = z.output<typeof SubtitleBatchEpisodeSchema>;
export type SubtitleSeasonBatch = z.output<typeof SubtitleSeasonBatchSchema>;
export type SubtitleNotificationItem = z.output<typeof ItemSchema>;

export function formatSeasonEpisodeCode(
  seasonNumber: number,
  episodeNumber: number | null,
): string {
  const season = String(seasonNumber).padStart(2, "0");
  if (episodeNumber === null) return `Season ${String(seasonNumber)}`;
  const episode = String(episodeNumber).padStart(2, "0");
  return `S${season}E${episode}`;
}

export function sortBatchEpisodes(
  episodes: readonly SubtitleBatchEpisode[],
): SubtitleBatchEpisode[] {
  return [...episodes].sort((left, right) => {
    const leftNum = left.episodeNumber ?? Number.MAX_SAFE_INTEGER;
    const rightNum = right.episodeNumber ?? Number.MAX_SAFE_INTEGER;
    if (leftNum !== rightNum) return leftNum - rightNum;
    return left.mediaId.localeCompare(right.mediaId);
  });
}

function formatEpisodeNumbers(
  episodes: readonly SubtitleBatchEpisode[],
): string {
  const sorted = sortBatchEpisodes(episodes);
  const labels = sorted.map((ep) =>
    ep.episodeNumber === null
      ? ep.title
      : `E${String(ep.episodeNumber).padStart(2, "0")}`,
  );
  if (labels.length <= 12) return `Episodes: ${labels.join(", ")}`;
  const shown = labels.slice(0, 12).join(", ");
  return `Episodes: ${shown}, and ${String(labels.length - 12)} more`;
}

export function formatSubtitleBatchMessage(
  batch: SubtitleSeasonBatch,
): InAppRender {
  const sorted = sortBatchEpisodes(batch.episodes);
  if (sorted.length <= 1) {
    const only = sorted[0];
    const code = formatSeasonEpisodeCode(
      batch.seasonNumber,
      only?.episodeNumber ?? null,
    );
    const title = `${batch.seriesTitle} ${code} has requested subtitles ready`;
    const href =
      only === undefined
        ? `/media/${encodeURIComponent(batch.seriesId)}`
        : `/media/${encodeURIComponent(only.mediaId)}`;
    return { title, body: null, href };
  }
  const title = `${batch.seriesTitle} Season ${String(batch.seasonNumber)} has requested subtitles ready (${String(sorted.length)} episodes)`;
  return {
    title,
    body: formatEpisodeNumbers(sorted),
    href: `/media/${encodeURIComponent(batch.seriesId)}`,
  };
}

export function mergeSubtitleItems(
  existing: readonly SubtitleNotificationItem[],
  incoming: readonly SubtitleNotificationItem[],
): SubtitleNotificationItem[] {
  const map = new Map<string, SubtitleNotificationItem>();
  for (const item of [...existing, ...incoming]) {
    map.set(`${item.mediaId}:${item.subtitleId ?? ""}`, item);
  }
  return [...map.values()].sort((left, right) =>
    left.mediaId.localeCompare(right.mediaId),
  );
}

export function mergeBatchEpisodes(
  existing: readonly SubtitleBatchEpisode[],
  incoming: readonly SubtitleBatchEpisode[],
): SubtitleBatchEpisode[] {
  const map = new Map<string, SubtitleBatchEpisode>();
  for (const episode of [...existing, ...incoming]) {
    map.set(episode.mediaId, episode);
  }
  return sortBatchEpisodes([...map.values()]);
}
