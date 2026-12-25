import { DAY_MS } from "#domain/retention.ts";

/** How long Sonarr may keep looking for the last episodes of a request. */
export const ARRIVAL_WINDOW_MS = 14 * DAY_MS;

export type LegacyTitle = {
  /** The app and its own number for the title, such as "sonarr:75". */
  id: string;
  kind: "movie" | "series";
  tmdbId: number;
  title: string;
  monitored: boolean;
  /** More episodes are expected. Always false for a movie. */
  continuing: boolean;
  queued: boolean;
  fileCount: number;
  /** Aired, monitored and without a file. */
  missing: readonly { season: number; episode: number }[];
};

export type HandoverStep =
  /** The old app looks after it, or nobody asked it to; there is nothing to do. */
  | { step: "none" }
  | { step: "wait"; reason: string }
  | { step: "release"; reason: string };

/** Decides who should be fetching a title that an old app knows about. */
export function handoverStep(
  title: LegacyTitle,
  known: { state: string; arrivingSince: Date } | null,
  facts: { now: Date; mediaIsDownloading: boolean },
): HandoverStep {
  // A release that stopped halfway is finished, whatever the app says now.
  if (known?.state === "releasing")
    return { step: "release", reason: "Finishing the handover" };
  if (!title.monitored) return { step: "none" };
  if (facts.mediaIsDownloading)
    return { step: "release", reason: "Media is already downloading it" };
  if (title.queued) return { step: "wait", reason: "Downloading" };
  if (title.fileCount === 0)
    return { step: "wait", reason: "Nothing downloaded yet" };
  const missing = title.missing.length;
  if (missing === 0) return { step: "release", reason: "Fully downloaded" };
  const since =
    known === null || known.state === "handed_over"
      ? facts.now
      : known.arrivingSince;
  return facts.now.getTime() - since.getTime() < ARRIVAL_WINDOW_MS
    ? { step: "wait", reason: `Waiting for ${episodes(missing)}` }
    : {
        step: "release",
        reason: `Media will look for ${episodes(missing)} instead`,
      };
}

function episodes(count: number) {
  return `${String(count)} episode${count === 1 ? "" : "s"}`;
}
