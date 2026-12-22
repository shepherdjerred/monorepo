import type { Availability } from "#shared/contract.ts";
import type {
  CalendarEvent,
  CalendarGroupedEpisode,
} from "#shared/household/calendar.ts";

const AVAILABILITY_PRIORITY: readonly Availability[] = [
  "importing",
  "validating",
  "downloading",
  "searching",
  "wanted",
  "quarantined",
  "removed",
  "available",
];

function padEpisode(value: number): string {
  return `E${String(value).padStart(2, "0")}`;
}

/** Format a compact range label for grouped episodes, e.g. `E01–E10`. */
export function formatEpisodeRange(
  episodes: readonly { episodeNumber: number }[],
): string {
  const first = episodes[0]?.episodeNumber;
  const last = episodes.at(-1)?.episodeNumber;
  if (first === undefined || last === undefined) return "";
  return first === last
    ? padEpisode(first)
    : `${padEpisode(first)}–${padEpisode(last)}`;
}

/** Deterministic slot key shared between SQL pagination and binge grouping. */
export function bingeDropId(
  rootMediaId: string,
  seasonNumber: number,
  date: string,
): string {
  return `binge:${rootMediaId}:s${String(seasonNumber)}:${date}`;
}

function groupAvailability(episodes: readonly CalendarEvent[]): Availability {
  if (episodes.every((episode) => episode.availability === "available")) {
    return "available";
  }
  const present = new Set(episodes.map((episode) => episode.availability));
  for (const state of AVAILABILITY_PRIORITY) {
    if (present.has(state)) return state;
  }
  return "wanted";
}

function latestObservedAt(episodes: readonly CalendarEvent[]): string | null {
  let latest: string | null = null;
  for (const episode of episodes) {
    if (episode.observedAt === null) continue;
    if (latest === null || episode.observedAt > latest) {
      latest = episode.observedAt;
    }
  }
  return latest;
}

function bingeKey(event: CalendarEvent): string | null {
  if (
    event.kind !== "episode" ||
    event.date === null ||
    event.seasonNumber === null ||
    event.episodeNumber === null
  ) {
    return null;
  }
  return bingeDropId(event.rootMediaId, event.seasonNumber, event.date);
}

function buildBingeDropEvent(
  id: string,
  episodes: readonly CalendarEvent[],
): CalendarEvent {
  const sorted = [...episodes].sort(
    (left, right) =>
      (left.episodeNumber ?? 0) - (right.episodeNumber ?? 0) ||
      left.id.localeCompare(right.id),
  );
  const first = sorted[0];
  if (first?.seasonNumber == null || first.date === null) {
    throw new Error(
      "Cannot build a binge drop without numbered dated episodes",
    );
  }
  const groupedEpisodes: CalendarGroupedEpisode[] = sorted.map((episode) => ({
    id: episode.id,
    mediaId: episode.mediaId,
    title: episode.title,
    seasonNumber: episode.seasonNumber ?? first.seasonNumber ?? 0,
    episodeNumber: episode.episodeNumber ?? 0,
    availability: episode.availability,
    observedAt: episode.observedAt,
  }));
  const episodeRange = formatEpisodeRange(groupedEpisodes);
  return {
    id,
    mediaId: first.mediaId,
    rootMediaId: first.rootMediaId,
    artwork: first.artwork,
    title: `Season ${String(first.seasonNumber)} (${episodeRange})`,
    seriesTitle: first.seriesTitle,
    seasonNumber: first.seasonNumber,
    episodeNumber: null,
    kind: "binge_drop",
    region: null,
    date: first.date,
    precision: "day",
    availability: groupAvailability(sorted),
    observedAt: latestObservedAt(sorted),
    episodeCount: groupedEpisodes.length,
    episodeRange,
    groupedEpisodes,
  };
}

/**
 * Collapse 2 or more dated episodes of the same `(seriesId, seasonNumber)`
 * airing on the exact same `YYYY-MM-DD` date into a single `binge_drop` event,
 * preserving individual episode metadata for disclosure expansion.
 * Single episodes and non-episode releases pass through unchanged.
 */
export function groupBingeDrops(
  events: readonly CalendarEvent[],
): CalendarEvent[] {
  const buckets = new Map<string, CalendarEvent[]>();
  for (const event of events) {
    const key = bingeKey(event);
    if (key === null) continue;
    const bucket = buckets.get(key);
    if (bucket === undefined) buckets.set(key, [event]);
    else bucket.push(event);
  }

  const emitted = new Set<string>();
  const result: CalendarEvent[] = [];
  for (const event of events) {
    const key = bingeKey(event);
    if (key === null) {
      result.push(event);
      continue;
    }
    const bucket = buckets.get(key);
    if (bucket === undefined || bucket.length < 2) {
      result.push(event);
      continue;
    }
    if (emitted.has(key)) continue;
    emitted.add(key);
    result.push(buildBingeDropEvent(key, bucket));
  }
  return result;
}
