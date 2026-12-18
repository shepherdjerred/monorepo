import type { Database } from "bun:sqlite";
import { z } from "zod";
import type { LibraryEntry } from "@shepherdjerred/streambot/sources/library.ts";

/**
 * Real album art for songs that arrive without music metadata: YouTube uploads and local audio
 * files whose titles read "Artist - Title". AI covers ("… (Plankton Cover)") keep the original
 * song's art; the character is reported separately so the web remote can badge it.
 */
export type SongQuery = {
  readonly artist: string;
  readonly title: string;
  /** The voice an AI cover imitates, e.g. "Plankton"; "AI" when the upload names none. */
  readonly cover?: { readonly character: string };
};

export type AiCoverBadge = {
  readonly kind: "ai-cover";
  readonly label: string;
};

/** "(Piano Cover)" is a person playing piano, not an imitated voice. */
const STYLE_WORDS = new Set([
  "acoustic",
  "piano",
  "guitar",
  "violin",
  "cello",
  "orchestral",
  "orchestra",
  "metal",
  "rock",
  "punk",
  "jazz",
  "lofi",
  "lo-fi",
  "live",
  "string",
  "strings",
  "a cappella",
  "acapella",
  "instrumental",
  "female",
  "male",
  "band",
  "full band",
  "karaoke",
  "8-bit",
  "8 bit",
  "music box",
  "ukulele",
  "drum",
  "bass",
  "saxophone",
  "sax",
  "harp",
  "flute",
]);

const DASH = /\s+[-–—]\s+/u;
const FEATURE = /\s+(?:\(|\[)?(?:ft\.?|feat\.?|featuring)\s.*$/iu;
/**
 * An edition suffix the catalog does not title the song with: "– Stripped", "- Remastered 2011",
 * "- Single Version", "- Live at …", or the unclosed "(Remastered" that `normalizeTitle` leaves
 * when it lifts a year out of "(Remastered 2009)".
 */
const EDITION_SEPARATOR = / [-–—] | ?[([] ?/gu;
const EDITION_WORDS =
  /^(?:(?:19|20)\d{2} )?(?:remaster(?:ed)?|stripped|live)\b|^[^-–—()[\]]*\bversion\b/iu;
/** The title before its first edition suffix; whitespace is already collapsed to single spaces. */
function withoutEdition(title: string): string {
  for (const match of title.matchAll(EDITION_SEPARATOR))
    if (EDITION_WORDS.test(title.slice(match.index + match[0].length)))
      return title.slice(0, match.index);
  return title;
}

/** "01 - FIRESTARTER": the "artist" is a track number. */
const TRACK_NUMBER = /^\d{1,3}$/u;

function coverCharacter(group: string): string | null {
  const text = group.trim();
  if (!text.toLowerCase().endsWith("cover")) return null;
  let name = text
    .slice(0, -"cover".length)
    .trim()
    .replace(/\s+by$/iu, "");
  const ai = /(?:^|\s)ai$/iu.test(name);
  if (ai) name = name.slice(0, -"ai".length).trim();
  if (name === "") return ai ? "AI" : null;
  if (!ai && STYLE_WORDS.has(name.toLowerCase())) return null;
  // A character's name is a proper noun; lowercase words are not a voice.
  if (!ai && !/^\p{Lu}/u.test(name)) return null;
  return name;
}

/**
 * Splits "Artist - Title (Plankton Cover)" into a song to look up. Bracketed groups (closed or a
 * trailing unclosed one), "| …" suffixes, edition suffixes and featured artists are dropped from
 * the lookup; a cover group is remembered as the character. Filenames spell the characters a
 * filesystem forbids ("/", "?", ":") as "_", so "_" searches as a space. Titles without an
 * "Artist - Title" dash, or whose "artist" is a track number, are not songs this can identify.
 */
export function parseSongTitle(raw: string): SongQuery | null {
  const groups = /\(([^()]*)\)|\[([^[\]]*)\]|[([]([^()[\]]*)$/gu;
  const normalized = raw.normalize("NFKC").replaceAll("_", " ").trim();
  const character =
    [...normalized.matchAll(groups)]
      .map((match) => coverCharacter(match[1] ?? match[2] ?? match[3] ?? ""))
      .find((name) => name !== null) ?? null;
  let text = normalized.replaceAll(groups, " ");
  text = text
    .replace(/\s*\|.*$/u, "")
    .replaceAll(/\s+/gu, " ")
    .trim();
  const dash = DASH.exec(text);
  if (dash === null) return null;
  const artist = text.slice(0, dash.index).replace(FEATURE, "").trim();
  const title = withoutEdition(
    text.slice(dash.index + dash[0].length).replace(FEATURE, ""),
  )
    .replaceAll(/^["“”']+|["“”']+$/gu, "")
    .trim();
  if (artist === "" || title === "" || TRACK_NUMBER.test(artist)) return null;
  return {
    artist,
    title,
    ...(character === null ? {} : { cover: { character } }),
  };
}

/** The song a local audio file holds: "Artist/Album/01 Title.flac", or an "Artist - Title" name. */
export function audioSong(
  entry: Pick<LibraryEntry, "relativePath" | "title">,
): SongQuery | null {
  const parts = entry.relativePath.split("/");
  const artist = parts[0];
  if (artist !== undefined && parts.length >= 2 && artist.trim() !== "") {
    const title = entry.title.replace(/^\d{1,3}[\s._-]+/u, "").trim();
    return title === "" ? null : { artist: artist.trim(), title };
  }
  return parseSongTitle(entry.title);
}

/** The web badge for an AI cover title, or undefined for anything else. */
export function aiCoverBadge(
  title: string | undefined,
): AiCoverBadge | undefined {
  if (title === undefined) return undefined;
  const character = parseSongTitle(title)?.cover?.character;
  return character === undefined
    ? undefined
    : { kind: "ai-cover", label: character };
}

export function songKey(song: Pick<SongQuery, "artist" | "title">): string {
  return (song.artist + "\n" + song.title).toLocaleLowerCase("en-US");
}

export type CachedSongArt =
  | { readonly kind: "hit"; readonly releaseGroup: string }
  | { readonly kind: "miss" };

const POSITIVE_TTL_MS = 30 * 24 * 60 * 60_000;
const NEGATIVE_TTL_MS = 7 * 24 * 60 * 60_000;
const RowSchema = z.object({
  release_group: z.uuid().nullable(),
  checked_at: z.number(),
});

/** Lookup outcomes, positive for 30 days and negative for 7; failures are never stored. */
export class SongArtworkCache {
  constructor(
    private readonly db: Database,
    private readonly now: () => number = Date.now,
  ) {
    db.run(
      "CREATE TABLE IF NOT EXISTS song_artwork (key TEXT PRIMARY KEY, release_group TEXT, checked_at INTEGER NOT NULL)",
    );
  }

  read(key: string): CachedSongArt | null {
    const raw = this.db
      .query(
        "SELECT release_group, checked_at FROM song_artwork WHERE key = ?1",
      )
      .get(key);
    if (raw === null) return null;
    const row = RowSchema.parse(raw);
    const age = this.now() - row.checked_at;
    if (row.release_group === null)
      return age < NEGATIVE_TTL_MS ? { kind: "miss" } : null;
    return age < POSITIVE_TTL_MS
      ? { kind: "hit", releaseGroup: row.release_group }
      : null;
  }

  write(key: string, releaseGroup: string | null): void {
    this.db
      .query(
        "INSERT INTO song_artwork VALUES (?1, ?2, ?3) ON CONFLICT(key) DO UPDATE SET release_group = excluded.release_group, checked_at = excluded.checked_at",
      )
      .run(key, releaseGroup, this.now());
  }
}

export type SongArtworkLookup =
  | CachedSongArt
  /** Busy or failed; nothing was stored, so a later render asks again. */
  | { readonly kind: "unavailable" };

/** Lookups wait behind MusicBrainz's one-request-per-second queue; keep most of it for search. */
const MAX_PENDING = 3;
/**
 * Release groups checked for a front cover, best first. Popular songs fan out across compilations
 * without art: none of "Maroon 5 - Payphone"'s top three groups has a front cover.
 */
const CANDIDATE_GROUPS = 6;

export class SongArtwork {
  private readonly pending = new Map<string, Promise<SongArtworkLookup>>();

  constructor(
    readonly cache: SongArtworkCache,
    private readonly deps: {
      /** Candidate MusicBrainz release groups for a song, best first. */
      releaseGroups: (
        artist: string,
        title: string,
        signal: AbortSignal,
      ) => Promise<readonly string[]>;
      fetch?: typeof fetch;
    },
  ) {}

  cached(song: SongQuery): CachedSongArt | null {
    return this.cache.read(songKey(song));
  }

  async lookup(song: SongQuery): Promise<SongArtworkLookup> {
    const key = songKey(song);
    const cached = this.cache.read(key);
    if (cached !== null) return cached;
    const existing = this.pending.get(key);
    if (existing !== undefined) return await existing;
    if (this.pending.size >= MAX_PENDING) return { kind: "unavailable" };
    const running = this.resolve(song, key);
    this.pending.set(key, running);
    try {
      return await running;
    } finally {
      this.pending.delete(key);
    }
  }

  private async resolve(
    song: SongQuery,
    key: string,
  ): Promise<SongArtworkLookup> {
    const signal = AbortSignal.timeout(20_000);
    try {
      const groups = await this.deps.releaseGroups(
        song.artist,
        song.title,
        signal,
      );
      for (const group of groups.slice(0, CANDIDATE_GROUPS))
        if (await this.hasFront(group, signal)) {
          this.cache.write(key, group);
          return { kind: "hit", releaseGroup: group };
        }
      this.cache.write(key, null);
      return { kind: "miss" };
    } catch {
      // Busy catalog, timeouts and network failures are transient; nothing is cached.
      return { kind: "unavailable" };
    }
  }

  private async hasFront(group: string, signal: AbortSignal): Promise<boolean> {
    const response = await (this.deps.fetch ?? fetch)(
      "https://coverartarchive.org/release-group/" + group + "/front-250",
      { method: "HEAD", redirect: "manual", signal },
    );
    await response.body?.cancel();
    if (response.status === 404) return false;
    if (response.ok || (response.status >= 300 && response.status < 400))
      return true;
    throw new Error("Cover Art Archive answered " + String(response.status));
  }
}
