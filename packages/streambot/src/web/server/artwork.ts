import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import type {
  PosterFetcher,
  PosterInfo,
} from "@shepherdjerred/streambot/metadata/tmdb.ts";
import {
  isAudioPath,
  type LibraryEntry,
} from "@shepherdjerred/streambot/sources/library.ts";
import type { Source } from "@shepherdjerred/streambot/sources/source.ts";
import { isRemoteArtworkUrl } from "@shepherdjerred/streambot/metadata/public-artwork.ts";
import { musicArtworkUrl } from "@shepherdjerred/streambot/music/artwork.ts";
import {
  parseSongTitle,
  type SongArtwork,
  type SongQuery,
} from "@shepherdjerred/streambot/music/song-artwork.ts";
import { WebError } from "./errors.ts";
import {
  PlexArtworkUnavailableError,
  type LibraryArtworkProvider,
} from "@shepherdjerred/streambot/metadata/plex.ts";

/** A title with no artwork stays without it for a day; browsers stop asking on every render. */
export const MISSING_ARTWORK_CACHE = "private, max-age=86400";
/** A lookup that was busy or failed is retried on a later render. */
const RETRY_ARTWORK_CACHE = "private, max-age=60";
const MISSING_MESSAGE = "Artwork is unavailable for this title.";

/** The cacheable 404 every artwork route answers with when a title has no picture. */
export function artworkMissing(cache = MISSING_ARTWORK_CACHE): Response {
  return Response.json(
    { code: "artwork_unavailable", message: MISSING_MESSAGE },
    { status: 404, headers: { "cache-control": cache, vary: "Cookie" } },
  );
}

function redirect(location: string, cache: string): Response {
  return new Response(null, {
    status: 302,
    headers: { location, "cache-control": cache, vary: "Cookie" },
  });
}

const YOUTUBE_HOSTS = new Set([
  "youtube.com",
  "www.youtube.com",
  "m.youtube.com",
  "music.youtube.com",
  "youtu.be",
]);

function isYouTubeUrl(value: string): boolean {
  try {
    return YOUTUBE_HOSTS.has(new URL(value).hostname);
  } catch {
    return false;
  }
}

/** The song a local audio file holds: "Artist/Album/01 Title.flac", or an "Artist - Title" name. */
function audioSong(entry: LibraryEntry): SongQuery | null {
  const parts = entry.relativePath.split("/");
  const artist = parts[0];
  if (artist !== undefined && parts.length >= 2 && artist.trim() !== "") {
    const title = entry.title.replace(/^\d{1,3}[\s._-]+/u, "").trim();
    return title === "" ? null : { artist: artist.trim(), title };
  }
  return parseSongTitle(entry.title);
}

/** Poster lookup is lazy: browsing and playback never wait for image metadata. */
export class WebArtwork {
  private key: Buffer = randomBytes(32);
  private songs: SongArtwork | undefined;
  private readonly pending = new Map<string, Promise<PosterInfo | null>>();

  constructor(
    private readonly library: () => readonly LibraryEntry[],
    private readonly fetchPoster: PosterFetcher | undefined,
    private readonly plex?: LibraryArtworkProvider,
  ) {}

  /**
   * Binds the deployment's stable signing secret, so artwork URLs survive restarts and stay
   * cacheable, and the song-art lookup. Without it, songs show no looked-up art.
   */
  connect(options: { secret: string; songs: SongArtwork }): void {
    this.key = createHmac("sha256", options.secret)
      .update("streambot-artwork-v1")
      .digest();
    this.songs = options.songs;
  }

  forEntry(entry: LibraryEntry, guildId: string): string | undefined {
    // Music files are not films: TMDB never knows them, so they use song art or nothing.
    if (isAudioPath(entry.path)) {
      const song = audioSong(entry);
      return song === null ? undefined : this.forSong(song, guildId, undefined);
    }
    return this.fetchPoster === undefined && this.plex === undefined
      ? undefined
      : "/api/artwork?" +
          new URLSearchParams({ guildId, id: this.id(entry.path) }).toString();
  }

  /**
   * The picture for a playing, queued or past source. `songTitle` opts a YouTube or search source
   * without music metadata into the "Artist - Title" album-art lookup; search results omit it.
   */
  forSource(
    source: Source | undefined,
    guildId: string,
    thumbnail?: string,
    songTitle?: string,
  ): string | undefined {
    const cover = musicArtworkUrl(source?.music, guildId);
    if (cover !== undefined) return cover;
    if (source?.kind === "file") {
      const entry = this.library().find((item) => item.path === source.path);
      return entry === undefined ? undefined : this.forEntry(entry, guildId);
    }
    const fallback =
      thumbnail !== undefined && isRemoteArtworkUrl(thumbnail)
        ? thumbnail
        : undefined;
    const songLike =
      songTitle !== undefined &&
      (source?.kind === "search" ||
        (source?.kind === "url" &&
          source.sportsEvent === undefined &&
          isYouTubeUrl(source.url)));
    const song = songLike ? parseSongTitle(songTitle) : null;
    return song === null ? fallback : this.forSong(song, guildId, fallback);
  }

  /** The cached answer when there is one; otherwise a signed lazy URL that looks it up. */
  private forSong(
    song: SongQuery,
    guildId: string,
    fallback: string | undefined,
  ): string | undefined {
    if (this.songs === undefined) return fallback;
    const cached = this.songs.cached(song);
    if (cached?.kind === "hit")
      return musicArtworkUrl({ artworkId: cached.releaseGroup }, guildId);
    if (cached?.kind === "miss") return fallback;
    return (
      "/api/artwork/song?" +
      new URLSearchParams({
        guildId,
        artist: song.artist,
        title: song.title,
        ...(fallback === undefined ? {} : { fallback }),
        sig: this.songSignature(song.artist, song.title, fallback ?? ""),
      }).toString()
    );
  }

  /** Answers a lazy song URL: the album art, the video thumbnail, or a cacheable 404. */
  async resolveSong(params: URLSearchParams): Promise<Response> {
    const guildId = params.get("guildId") ?? "";
    const artist = params.get("artist") ?? "";
    const title = params.get("title") ?? "";
    const fallback = params.get("fallback") ?? "";
    const expected = Buffer.from(
      this.songSignature(artist, title, fallback),
      "hex",
    );
    const given = Buffer.from(params.get("sig") ?? "", "hex");
    if (
      artist === "" ||
      title === "" ||
      this.songs === undefined ||
      given.length !== expected.length ||
      !timingSafeEqual(given, expected)
    )
      return artworkMissing();
    const thumbnail =
      fallback !== "" && isRemoteArtworkUrl(fallback) ? fallback : undefined;
    const found = await this.songs.lookup({ artist, title });
    if (found.kind === "hit")
      return redirect(
        musicArtworkUrl({ artworkId: found.releaseGroup }, guildId) ?? "",
        MISSING_ARTWORK_CACHE,
      );
    const cache =
      found.kind === "miss" ? MISSING_ARTWORK_CACHE : RETRY_ARTWORK_CACHE;
    return thumbnail === undefined
      ? artworkMissing(cache)
      : redirect(thumbnail, cache);
  }

  async resolve(
    id: string,
    plexEnabled = false,
    signal?: AbortSignal,
  ): Promise<Response> {
    const entry = this.library().find((item) => this.id(item.path) === id);
    if (entry === undefined || isAudioPath(entry.path)) return artworkMissing();
    if (plexEnabled) return await this.plexImage(entry, signal);
    if (this.fetchPoster === undefined) return artworkMissing();
    const title = entry.series ?? entry.title;
    const key = title.toLowerCase() + "|" + String(entry.year ?? "");
    let pending = this.pending.get(key);
    if (pending === undefined) {
      if (this.pending.size >= 1000) {
        const oldest = this.pending.keys().next().value;
        if (oldest !== undefined) this.pending.delete(oldest);
      }
      pending = this.fetchPoster(title, entry.year ?? null);
      this.pending.set(key, pending);
    }
    const poster = await pending;
    if (poster === null) return artworkMissing();
    if (!isRemoteArtworkUrl(poster.posterUrl))
      throw new Error("Poster metadata returned an unsupported artwork URL");
    return Response.redirect(poster.posterUrl, 302);
  }

  private async plexImage(
    entry: LibraryEntry,
    signal?: AbortSignal,
  ): Promise<Response> {
    if (this.plex === undefined)
      throw new Error("Plex posters are enabled without Plex bootstrap");
    let image;
    try {
      image = await this.plex.image(entry.path, signal);
    } catch (error) {
      if (error instanceof PlexArtworkUnavailableError)
        throw new WebError(502, "artwork_unavailable", error.message);
      throw error;
    }
    if (image === null) return artworkMissing();
    return new Response(image.bytes, {
      headers: {
        "content-type": image.contentType,
        "cache-control": "private, max-age=300",
        vary: "Cookie",
      },
    });
  }

  private songSignature(artist: string, title: string, fallback: string) {
    return createHmac("sha256", this.key)
      .update(JSON.stringify(["song", artist, title, fallback]))
      .digest("hex");
  }

  private id(entryPath: string): string {
    return createHmac("sha256", this.key).update(entryPath).digest("hex");
  }
}
