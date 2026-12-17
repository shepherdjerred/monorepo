import type { Source } from "@shepherdjerred/streambot/sources/source.ts";
import { sportsEventForSource } from "@shepherdjerred/streambot/sports/sports-resolver.ts";

/**
 * The finite `source` label on time-to-playback: which kind of media a play started. Sports
 * launches render provider pages and probe live inputs, so they are measured apart from library and
 * music plays rather than averaged into them.
 */
export type PlaybackSourceLabel =
  | "sports"
  | "music"
  | "library"
  | "url"
  | "search"
  | "unknown";

export function playbackSourceLabel(
  source: Source | undefined,
): PlaybackSourceLabel {
  if (source === undefined) return "unknown";
  if (
    source.kind === "url" &&
    (source.sportsEvent !== undefined ||
      sportsEventForSource(source.url) !== null)
  )
    return "sports";
  if (source.music !== undefined) return "music";
  switch (source.kind) {
    case "file": {
      return "library";
    }
    case "url": {
      return "url";
    }
    case "search": {
      return "search";
    }
  }
}
