import { isImportablePlaylistUrl } from "@shepherdjerred/streambot/music/playlist-contracts.ts";
import { isSpotifyLink } from "./playlist-model.ts";

/** A refusal the form shows without asking the server. */
export function refusal(message: string) {
  return { status: 0, code: "invalid_request", message, reference: null };
}

/** Why a link cannot be imported, checked before the server is asked; null when it can be. */
export function importRefusal(url: string, spotifyOff: boolean): string | null {
  if (!isImportablePlaylistUrl(url))
    return "Paste a public Spotify playlist, album or track link, or a YouTube playlist link.";
  return spotifyOff && isSpotifyLink(url)
    ? "Spotify links are not enabled in this server."
    : null;
}
