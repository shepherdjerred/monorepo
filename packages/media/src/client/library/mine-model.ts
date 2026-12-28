import type { z } from "zod";
import type { Availability } from "#shared/contract.ts";
import type { RequestList } from "#shared/api.ts";
import type { RequestInterestListSchema } from "#shared/household/interests.ts";
import {
  downloadDetail,
  type DownloadDetail,
} from "#client/presentation/download.ts";

export type Request = RequestList[number];
export type Interest = z.infer<
  typeof RequestInterestListSchema
>["items"][number];

/**
 * One thing a person asked for, joined from the two reads that each know
 * part of it. They share the request's id:
 *
 * - `request`: the row of `GET /requests`, which names the title it belongs
 *   to and how far along it is;
 * - `interest`: whether the person still follows it, and any "still
 *   watching?" check waiting on them.
 */
export type MineAsk = {
  requestId: string;
  userId: string | null;
  request: Request | null;
  interest: Interest | null;
};

/** Season-level summary for covered requests (hides episode-by-episode noise). */
export type MineSeasonSummary = {
  seasonNumber: number;
  label: string;
  readyCount: number;
  totalCount: number;
  availability: Availability;
  airing: Request["airing"];
  seasonRequest: Request | null;
};

/** A film or series with everything asked of it, shown once. */
export type MineTitle = {
  rootMediaId: string;
  name: string | null;
  posterPath: string | null;
  asks: MineAsk[];
  /** Seasons and episodes an ask fans out to; each is its own request row. */
  covered: Request[];
  /** Season-grouped summary of `covered`, sorted by season number. */
  seasons: MineSeasonSummary[];
  /** Published LibraryAsset bytes on disk for this title (0 when not on disk). */
  diskSizeBytes: number;
  /** Live download progress & ETA when actively downloading. */
  download: DownloadDetail | null;
  /** A "still watching?" check on one of the asks is waiting for an answer. */
  needsAnswer: boolean;
};

/**
 * Whether the person has let this ask go: they finished it, stopped following
 * it, or never answered its check. The request itself stays `active` when
 * they do, so the interest is what says Media no longer acquires it for them.
 * A request with no interest of its own says nothing of the kind.
 */
export function releasedInterest(interest: Interest | null): boolean {
  return interest !== null && interest.interestState !== "following";
}

export function awaitsAnswer(interest: Interest | null): boolean {
  return (
    interest !== null &&
    interest.noticeEventId !== null &&
    interest.interestState === "following"
  );
}

function rootOf(ask: MineAsk): string {
  const root = ask.request?.rootMediaId ?? ask.interest?.mediaId;
  if (root === undefined) throw new Error("An ask names no title");
  return root;
}

function nameOf(asks: readonly MineAsk[], covered: readonly Request[]) {
  for (const ask of asks) {
    if (ask.request !== null) return ask.request.rootTitle;
  }
  const [part] = covered;
  // Without a covered part only an interest is left: it names what was asked
  // for, which is the title itself unless the ask was for a season or an
  // episode.
  return part === undefined
    ? (asks.find((ask) => ask.interest !== null)?.interest?.title ?? null)
    : part.rootTitle;
}

function posterOf(asks: readonly MineAsk[], covered: readonly Request[]) {
  for (const ask of asks) {
    const poster =
      ask.request?.artwork.posterPath ?? ask.interest?.artwork?.posterPath;
    if (poster !== undefined && poster !== null) return poster;
  }
  return covered[0]?.artwork.posterPath ?? null;
}

/**
 * Everything the reads say about the reader's titles, one entry per film or
 * series: the titles that need an answer first, then by name.
 *
 * A row of `GET /requests` is an ask when a person made it directly: it has
 * an interest of its own, or it is for the film or series itself. Every other
 * row is a season or episode that such an ask covers.
 */
function diskSizeOf(asks: readonly MineAsk[], covered: readonly Request[]) {
  for (const ask of asks) {
    if (ask.request?.diskSizeBytes !== undefined)
      return ask.request.diskSizeBytes;
  }
  return (
    covered.find((row) => row.diskSizeBytes !== undefined)?.diskSizeBytes ?? 0
  );
}

const SEASON_AVAILABILITY_PRIORITY: Record<Availability, number> = {
  importing: 6,
  validating: 5,
  downloading: 4,
  searching: 3,
  quarantined: 2,
  removed: 1,
  wanted: 0,
  available: -1,
};

function seasonAvailability(
  seasonRequest: Request | null,
  episodes: readonly Request[],
): { availability: Availability; airing: Request["airing"] } {
  if (episodes.length === 0) {
    return {
      availability: seasonRequest?.media.availability ?? "wanted",
      airing: seasonRequest?.airing,
    };
  }
  const activeEpisodes = episodes.filter((ep) => ep.active);
  const pool = activeEpisodes.length > 0 ? activeEpisodes : episodes;
  const incomplete = pool.filter((ep) => ep.media.availability !== "available");
  if (incomplete.length === 0) {
    return { availability: "available", airing: undefined };
  }
  const primary = incomplete.toSorted(
    (a, b) =>
      SEASON_AVAILABILITY_PRIORITY[b.media.availability] -
      SEASON_AVAILABILITY_PRIORITY[a.media.availability],
  )[0];
  const availability = primary?.media.availability ?? "wanted";
  const airing =
    availability === "wanted"
      ? (incomplete.find((ep) => ep.airing !== undefined)?.airing ??
        seasonRequest?.airing)
      : undefined;
  return { availability, airing };
}

function summarizeSeasons(covered: readonly Request[]): MineSeasonSummary[] {
  const bySeason = new Map<
    number,
    { seasonRequest: Request | null; episodes: Request[] }
  >();
  for (const row of covered) {
    const seasonNumber = row.media.seasonNumber;
    if (seasonNumber === null) continue;
    let bucket = bySeason.get(seasonNumber);
    if (bucket === undefined) {
      bucket = { seasonRequest: null, episodes: [] };
      bySeason.set(seasonNumber, bucket);
    }
    if (row.media.kind === "season") bucket.seasonRequest = row;
    else if (row.media.kind === "episode") bucket.episodes.push(row);
  }
  return [...bySeason.entries()]
    .sort(([a], [b]) => a - b)
    .map(([seasonNumber, { seasonRequest, episodes }]) => {
      const readyCount = episodes.filter(
        (ep) => ep.media.availability === "available",
      ).length;
      const totalCount =
        episodes.length > 0 ? episodes.length : seasonRequest === null ? 0 : 1;
      const effectiveReady =
        episodes.length > 0
          ? readyCount
          : seasonRequest?.media.availability === "available"
            ? 1
            : 0;
      const { availability, airing } = seasonAvailability(
        seasonRequest,
        episodes,
      );
      return {
        seasonNumber,
        label:
          seasonNumber === 0 ? "Specials" : `Season ${String(seasonNumber)}`,
        readyCount: effectiveReady,
        totalCount,
        availability,
        airing,
        seasonRequest,
      };
    });
}

export function mineTitles(input: {
  requests: readonly Request[];
  interests: readonly Interest[];
  now?: number;
}): MineTitle[] {
  const now = input.now ?? Date.now();
  const requests = new Map(input.requests.map((row) => [row.id, row]));
  const interests = new Map(input.interests.map((row) => [row.requestId, row]));

  const asked = new Set(interests.keys());
  for (const row of input.requests)
    if (row.mediaId === row.rootMediaId) asked.add(row.id);

  const titles = new Map<string, { asks: MineAsk[]; covered: Request[] }>();
  const titleOf = (rootMediaId: string) => {
    const existing = titles.get(rootMediaId);
    if (existing !== undefined) return existing;
    const created = { asks: [], covered: [] };
    titles.set(rootMediaId, created);
    return created;
  };
  for (const requestId of asked) {
    const request = requests.get(requestId) ?? null;
    const interest = interests.get(requestId) ?? null;
    const ask: MineAsk = {
      requestId,
      userId: request?.userId ?? interest?.userId ?? null,
      request,
      interest,
    };
    titleOf(rootOf(ask)).asks.push(ask);
  }
  for (const row of input.requests)
    if (!asked.has(row.id)) titleOf(row.rootMediaId).covered.push(row);

  return [...titles]
    .map(([rootMediaId, { asks, covered }]): MineTitle => {
      const name = nameOf(asks, covered);
      const allRows = [
        ...asks.flatMap((ask) => (ask.request === null ? [] : [ask.request])),
        ...covered,
      ];
      return {
        rootMediaId,
        name,
        posterPath: name === null ? null : posterOf(asks, covered),
        asks,
        covered,
        seasons: summarizeSeasons(covered),
        diskSizeBytes: diskSizeOf(asks, covered),
        download: downloadDetail(allRows, now),
        needsAnswer: asks.some((ask) => awaitsAnswer(ask.interest)),
      };
    })
    .sort(
      (left, right) =>
        Number(right.needsAnswer) - Number(left.needsAnswer) ||
        (left.name ?? "\u{FFFD}").localeCompare(right.name ?? "\u{FFFD}"),
    );
}
