import type { PosterFetcher } from "@shepherdjerred/streambot/metadata/tmdb.ts";
import { musicArtworkUrl } from "@shepherdjerred/streambot/music/artwork.ts";
import {
  audioSong,
  type SongArtwork,
} from "@shepherdjerred/streambot/music/song-artwork.ts";
import {
  isAudioPath,
  type LibraryEntry,
} from "@shepherdjerred/streambot/sources/library.ts";
import { parseTitleYear } from "@shepherdjerred/streambot/sources/normalize.ts";
import type { PlaybackView } from "@shepherdjerred/streambot/machine/view.ts";

export type CardArtworkDeps = {
  readonly fetchPoster?: PosterFetcher | undefined;
  readonly songArtwork?: (() => SongArtwork | undefined) | undefined;
  readonly library?: (() => readonly LibraryEntry[]) | undefined;
};

/**
 * Artwork for the card of a local file: the album cover for a song, the TMDB poster for a video, or
 * null when none applies. Throws on lookup failure; the caller treats artwork as cosmetic.
 */
export async function lookupCardArtwork(
  deps: CardArtworkDeps,
  trackTitle: string,
  view: PlaybackView,
): Promise<string | null> {
  const source = view.current?.source;
  if (view.current?.kind !== "file") {
    return null;
  }
  return source?.kind === "file" && isAudioPath(source.path)
    ? await lookupSongCover(deps, source.path)
    : await lookupMoviePoster(deps, trackTitle);
}

async function lookupMoviePoster(
  deps: CardArtworkDeps,
  trackTitle: string,
): Promise<string | null> {
  if (deps.fetchPoster === undefined) {
    return null;
  }
  const { title, year } = parseTitleYear(trackTitle);
  const poster = await deps.fetchPoster(title, year);
  return poster?.posterUrl ?? null;
}

/** TMDB never knows a song, so a local audio file shows its album cover or nothing. */
async function lookupSongCover(
  deps: CardArtworkDeps,
  filePath: string,
): Promise<string | null> {
  const songs = deps.songArtwork?.();
  const entry = deps.library?.().find((item) => item.path === filePath);
  const song = entry === undefined ? null : audioSong(entry);
  if (songs === undefined || song === null) {
    return null;
  }
  const found = await songs.lookup(song);
  return found.kind === "hit"
    ? (musicArtworkUrl({ artworkId: found.releaseGroup }) ?? null)
    : null;
}
