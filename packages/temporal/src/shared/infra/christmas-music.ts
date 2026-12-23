export type ChristmasPlaylist = {
  readonly name: string;
  readonly url: string;
};

/**
 * Curated Apple Music holiday playlists shuffled on arrival (one picked per
 * `welcomeHome` run). HA's native Sonos integration resolves Apple Music
 * playlist share links via SoCo's ShareLinkPlugin.
 */
export const CHRISTMAS_ARRIVAL_PLAYLISTS: readonly ChristmasPlaylist[] = [
  {
    name: "Essential Christmas",
    url: "https://music.apple.com/us/playlist/essential-christmas/pl.b0e04e25887741ea845e1d5c88397fd4",
  },
  {
    name: "Holiday Hits",
    url: "https://music.apple.com/us/playlist/holiday-hits/pl.6ea68024aeae49ca9e81eaac6ef929cf",
  },
  {
    name: "Cozy Christmas",
    url: "https://music.apple.com/us/playlist/cozy-christmas/pl.9bd1ebf3dc9149dd8a3fe41b2ff22a16",
  },
  {
    name: "Christmas Chill",
    url: "https://music.apple.com/us/playlist/christmas-chill/pl.ae29c27edccf49a98db25a0212522db0",
  },
  {
    name: "All I Want for Christmas Is Pop",
    url: "https://music.apple.com/us/playlist/all-i-want-for-christmas-is-pop/pl.099d868325394f949586d8a071a084f1",
  },
  {
    name: "Acoustic Christmas",
    url: "https://music.apple.com/us/playlist/acoustic-christmas/pl.6f77eb276e274b2d93cc4d38d17ca6b3",
  },
  {
    name: "Holiday Cocktail Party",
    url: "https://music.apple.com/us/playlist/holiday-cocktail-party/pl.c21e1cd068b54c3581f4c92d9e1545b5",
  },
  {
    name: "Classical Christmas",
    url: "https://music.apple.com/us/playlist/classical-christmas/pl.6b498dbf3aed441dac75bd335e1d3dd5",
  },
  {
    name: "Holiday Soundtracks",
    url: "https://music.apple.com/us/playlist/holiday-soundtracks/pl.04257c01bd1a4657a9532082a3288d93",
  },
  {
    name: "Jazz Christmas",
    url: "https://music.apple.com/us/playlist/jazz-christmas/pl.3bf312fc0f144045bcdf41351fa6c1bf",
  },
] as const;

/**
 * Indoor Sonos speakers grouped for quiet ambient holiday arrival playback.
 * Excludes `media_player.rooftop` (outdoor / seasonally offline).
 */
export const CHRISTMAS_ARRIVAL_SPEAKERS = [
  "media_player.living_room",
  "media_player.bedroom",
  "media_player.master_bathroom",
  "media_player.guest_bathroom",
  "media_player.record_player",
] as const;

export const CHRISTMAS_ARRIVAL_VOLUME = 0.08;
export const CHRISTMAS_ARRIVAL_START_HOUR = 7;
export const CHRISTMAS_ARRIVAL_END_HOUR = 22;
export const CHRISTMAS_PLAYLIST_MEMO_KEY = "christmasPlaylist" as const;
export const RECENT_CHRISTMAS_PLAYLIST_SCAN_LIMIT = 25;
