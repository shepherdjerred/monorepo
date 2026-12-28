import type { MediaItem } from "#shared/contract.ts";
import type { Copy } from "./copy.ts";

export const REQUEST_CANCELLED: Copy = {
  label: "Request cancelled",
  tone: "neutral",
};

/** A subtitle language as people write it: "English", not "en". */
function languageName(code: string): string {
  return (
    new Intl.DisplayNames(undefined, { type: "language" }).of(code) ?? code
  );
}

/** "English and Chinese subtitles", or null when none were asked for. */
export function subtitlesPhrase(languages: readonly string[]): string | null {
  if (languages.length === 0) return null;
  const list = new Intl.ListFormat(undefined, { type: "conjunction" }).format(
    languages.map((code) => languageName(code)),
  );
  return `${list} subtitles`;
}

type Asked = Pick<
  MediaItem,
  "kind" | "title" | "seasonNumber" | "episodeNumber" | "seriesStatus"
>;

/** A season or episode by its numbers and, for an episode, its name. */
function partName(item: Asked): string {
  return item.kind === "season"
    ? `Season ${String(item.seasonNumber)}`
    : `Season ${String(item.seasonNumber)}, episode ${String(item.episodeNumber)}: ${item.title}`;
}

/**
 * What a request asks for, in the words of the person who made it.
 * Movies return `null` because the title and poster already identify a film;
 * ended or cancelled series omit "new episodes as they air".
 */
export const ASKED_FOR_COPY = {
  movie: () => null,
  series: (item, options) => {
    const ended =
      item.seriesStatus === "ended" || item.seriesStatus === "cancelled";
    return [
      options.onlyNew ? "Only new episodes" : "The whole series",
      ...(!ended && options.future && !options.onlyNew
        ? ["new episodes as they air"]
        : []),
      ...(options.specials ? ["specials"] : []),
    ].join(", ");
  },
  season: (item) => partName(item),
  episode: (item) => partName(item),
} as const satisfies Record<
  MediaItem["kind"],
  (
    item: Asked,
    options: { future: boolean; onlyNew: boolean; specials: boolean },
  ) => string | null
>;
