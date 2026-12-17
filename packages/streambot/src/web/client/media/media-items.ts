import type {
  LibraryBrowsePageSchema,
  LibraryItemSchema,
} from "@shepherdjerred/streambot/web/shared/contracts.ts";
import type { PlaylistSummary } from "@shepherdjerred/streambot/music/playlist-contracts.ts";
import type { RowAction } from "@shepherdjerred/streambot/web/shared/search-contracts.ts";
import type { z } from "zod";
import type { MediaItem } from "./row-model.ts";
import { collectionLabel } from "@shepherdjerred/streambot/web/shared/collection-label.ts";

type LibraryTitle = z.infer<typeof LibraryBrowsePageSchema>["items"][number];
type LibraryEntry = z.infer<typeof LibraryItemSchema>;

function joined(parts: readonly (string | undefined)[]): string {
  return parts.filter((part) => part !== undefined && part !== "").join(" · ");
}

/** A library file plays only as video; a series opens its episodes. */
export function libraryItem(title: LibraryTitle): MediaItem {
  const artwork =
    title.artworkUrl === undefined ? {} : { artworkUrl: title.artworkUrl };
  if ("kind" in title && title.kind === "series")
    return {
      key: "series:" + title.id,
      kind: "series",
      title: title.series,
      subtitle: joined([
        collectionLabel(title.library),
        `${String(title.episodes)} episode${title.episodes === 1 ? "" : "s"}`,
      ]),
      ...artwork,
      actions: [],
      selection: null,
      href:
        "/library?" + new URLSearchParams({ series: title.series }).toString(),
    };
  return libraryEntry(title);
}

export function libraryEntry(entry: LibraryEntry): MediaItem {
  const episode =
    entry.season === undefined || entry.episode === undefined
      ? undefined
      : `S${String(entry.season)} · E${String(entry.episode)}`;
  return {
    key: "library:" + entry.id,
    kind: "library",
    title: entry.title,
    subtitle: joined([
      episode ?? collectionLabel(entry.library),
      entry.year?.toString(),
    ]),
    ...(entry.artworkUrl === undefined ? {} : { artworkUrl: entry.artworkUrl }),
    actions: ["watch"],
    selection: { kind: "library", id: entry.id },
  };
}

/** What a playlist is, and what it holds, as its row says it. */
export const PLAYLIST_KIND_LABEL = { music: "Music", video: "Video" } as const;

function playlistCount(playlist: PlaylistSummary): string {
  const noun = playlist.kind === "music" ? "song" : "video";
  return `${String(playlist.count)} ${noun}${playlist.count === 1 ? "" : "s"}`;
}

/**
 * A saved playlist plays the way its kind says: Music with Listen, Video with Watch. Where Listen
 * is not allowed, a Music playlist still plays its songs' videos with Watch.
 */
export function playlistItem(
  playlist: PlaylistSummary,
  listenAllowed: boolean,
): MediaItem {
  const actions: RowAction[] =
    !listenAllowed || playlist.kind === "video" ? ["watch"] : ["listen"];
  return {
    key: "playlist:" + playlist.id,
    kind: "playlist",
    title: playlist.name,
    subtitle: joined([
      PLAYLIST_KIND_LABEL[playlist.kind],
      playlistCount(playlist),
      playlist.owned ? undefined : "Shared",
    ]),
    ...(playlist.artworkUrl === undefined
      ? {}
      : { artworkUrl: playlist.artworkUrl }),
    actions: playlist.count === 0 ? [] : actions,
    href: "/playlists/" + encodeURIComponent(playlist.id),
    selection: {
      kind: "playlist",
      id: playlist.id,
      revision: playlist.revision,
    },
  };
}
