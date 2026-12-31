# streambot

Discord media orchestrator: streams local media files and yt-dlp/URL sources
into Discord voice channels, controlled through `/stream` commands, the voice
assistant, player cards, or an authenticated web remote. Music plays as audio over the voice connection; video plays as a
Go Live stream. One Bun process serves many servers — and many voice channels
per server — concurrently.

Media requests default to a federated history, local-library, and YouTube
search. Character renditions such as “Beggin by Plankton” also search explicit
AI-cover spellings. Ambiguous results become numbered follow-ups instead of
silently playing a weak match. `/stream playback join` starts an idle listening session;
the same speaker may answer a clarification twice without repeating the wake
phrase.

## Local music library

Audio files (`flac`, `mp3`, `opus`, `m4a`, `wav`, `ogg`) under `/data/music` are
scanned as the `music` library root and matched by title like any other local
file. They have no video stream, so they classify as music and play audio-only.
`/data/music` is the `streambot-music-pvc` persistent volume (unlike
`/data/videos`, an emptyDir), populated by hand:

```bash
kubectl -n media cp "Artist - Title.flac" deploy/media-streambot:/data/music/
```

The library rescans periodically; new files appear without a restart.

### Local files in playlists

Audio files can be saved in playlists beside streaming songs. A playlist item
stores the file as a saved file source (no database migration), so a mixed
playlist keeps its order across restarts.

- **Web:** search results for an audio file offer Listen (channel 1). Open a
  Music playlist you own, choose _Edit_, and use _Add local music_ to search the
  library and add a file. Local items show their title and no match picker.
- **Discord:** `/music playlist add playlist:<name or ID> track:<file>`
  autocompletes from the `music` library.
- **Playing:** a playlist plays local audio on channel 1 like any music. If a
  file has been removed from `/data/music`, playing the playlist fails with a
  `file_missing` error naming the file instead of silently skipping it.

## Numbered playback channels

When the guild's numbered-channel beta is enabled, `/stream select channel:1`
selects mic audio (the default). `/stream select channel:2` selects Go Live
video on the **same userbot**. Channels 3 and higher use additional userbots.
These numbers are playback slots inside your current Discord voice channel.
Selection allocates no account and is personal to you; it resets when you
leave the voice channel or Streambot restarts. `/stream channels` lists the
slots, your selection, current items, and queue lengths.

For music alongside a movie, queue music on 1, select 2, then queue the movie.
For another movie in that voice channel, select 3. A YouTube video queued on
1 plays audio only. Sports and subtitles require selecting 2 or higher.
Playback, queue, volume, and seek commands target your selected slot; player
card buttons target the exact playback instance shown on that card.
`/stream stop` stops one slot. `/stream playback leave` stops the entire room
and requires an admin. `/stream playback chapters` lists chapter markers.

The default-off `streambot-numbered-channels-enabled` flag targets guilds and
is latched for an active room. It overrides the older music transport gate.
Existing mixed queues finish under the legacy model before numbered playback
can start. Account availability is shared globally, so an idle slot does not
guarantee a free account. Each video retains its own soundtrack; only channel
1 writes media to the mic. StreamEast remains a video source in this model.

## How it works

Discord bots cannot stream video into voice; only user accounts can. Streambot
therefore splits identities:

- **Command bot** (`discord.js`, bot token) — the ToS-clean control plane:
  registers global slash commands, routes each interaction to the right
  session, renders the status/queue player card.
- **Userbot pool** (`@shepherdjerred/discord-user-gateway`, `USER_TOKENS`) — N streaming
  accounts. A play acquires a free userbot that is a member of the requesting
  guild; account leases remain exclusive across voice channels and guilds.
- **Rooms and sessions** — a room coordinator owns one XState v5 actor per
  numbered playback slot, each with its own queue, loop, volume, and clock.
  Slots 1+2 share a connection lease, and only one assistant listens per room.
  A versioned atomic room snapshot restores every slot across restarts.
  Each playback attempt checkpoints state before entering native media code,
  including retries, so recovery does not depend on the first periodic checkpoint.
- **Media history** — `/state/streambot.sqlite` records queue requests and
  playback starts for one year. Discovery combines the requesting user's
  cross-server history with the current guild's history. Favorites and saved
  queues remain until explicitly removed. Raw audio and transcripts never
  enter this database.
- **Web remote** — a React client served by the same Bun process. Discord OAuth
  establishes identity; live guild membership and voice state authorize each
  media request. Everyone currently in the channel can control playback through
  the web remote. Slash, voice, and card permissions keep their existing policy.
  Slash and voice commands keep their own routing: with
  `streambot-automatic-channel-routing-enabled`, `Auto` routes music to 1 and Plex, sports,
  and other video to 2, and `/stream select` sets a personal numbered channel. The web
  remote uses neither and never changes the personal selection. Every web `play` command
  carries `transport: "listen" | "watch"`: Listen plays voice audio on channel 1, Watch
  plays Go Live video on channel 2 (or an explicit `playbackChannel` ≥ 2 up to the
  server's maximum for another stream); in a legacy room it becomes the item's mode on the
  single queue. A `station` start may omit the slot (Radio lands on channel 1, TV on
  channel 2), while `station` off and the player controls name the slot of the card they
  came from (`src/web/server/command/targeting.ts`). Each slot retains its own queue, and
  legacy sessions finish in their original mode.
  Play results report `destination { transport, voiceChannelName }` (returned to the
  requesting viewer only) and `position` (0 when it starts immediately). Refusals are 409s:
  `no_video` (ffprobe found no picture for Watch), `listen_disabled`
  (`streambot-music-over-voice-enabled` off), `listen_sports`, `stream_limit`, and
  `channels_unavailable` (an extra stream in a legacy room).
  Only `remove`, `move`, and subtitle choices are bound to the room player's `revision`;
  every other command applies to the current state. `pause`, `resume`, `skip`, and `seek`
  accept the room item's opaque `token` as `expectCurrent` and answer `item_finished` when
  a different item is playing. Every command is refused with `channel_changed` once the
  viewer has left the voice channel it names.
  The search query, Library filters, and the open playlist live in the URL; Discord's
  `/music` and `/plex` links open Home. Sign-in returns to the page's path.
  Media paths and subtitle references stay on the server behind opaque IDs.
  The Plex poster rollout gives Plex a movie/show poster grid. A show opens
  season-grouped episodes; queue, player, and search retain compact artwork.
  Local media uses the selected Plex movie or series poster, matched by exact
  media file path. Missing Plex artwork keeps a placeholder without a TMDB lookup.
  `streambot-plex-posters-enabled` controls this per user/server; disabling it
  restores the existing rows and TMDB artwork. Plex images are served through
  the authenticated Streambot endpoint; its token and internal URLs stay on the server.
  Metadata refreshes lazily after five minutes and never delays browsing or playback.
  `PLEX_BASE_URL` and `PLEX_TOKEN` are optional bootstrap and must be supplied together.
  StreamEast artwork uses the provider's public team and league logos; missing art
  has a generic matchup card. YouTube flat search metadata supplies thumbnails.
  Queue entries retain their requester and enqueue time across reorder and restart,
  including when history is disabled; older entries may have an unknown enqueue time.
  History has separate Mine (all this user's plays) and Server views, 50 runs per page,
  source and title filters, and the existing one-year retention. Repeated plays remain
  individual runs. Sports remain visible after ending, but replay checks today's event
  identity again before allocating playback. The SQLite upgrade preserves favorites
  and saved queues. Help, eligible play tips, and player cards link to the web remote.
  Production reuses the existing Plex service and 1Password-backed token. YouTube
  discovery shows its real thumbnails. Poster lookup is lazy and does not hold
  up library browsing or playback. The Live sports tab searches today's
  StreamEast and TVSportsLive events and offers queue, play-next, and play-now.
  Selecting one provider fetches only that provider; All sports providers combines
  available listings. Slow requests stop with a retry message rather than leaving
  the tab loading indefinitely.
  Upcoming events cannot be queued; the existing sports gate and control
  restrictions apply.
  Unexpected request failures log a known endpoint and bounded error categories,
  including nested provider failures, without recording URLs, request input,
  identities, or raw error messages.
- **Transports** — the userbot emits media two ways. Numbered slots fix the
  transport; legacy queues choose per item. Music
  plays as microphone audio over the ordinary voice connection (`speaking: 1`,
  a green ring); video plays as a Go Live stream. Both share the one voice
  connection, allowing mic audio and Go Live concurrently. A single mixer owns every outbound audio frame, because
  the assistant speaks over that same connection and two Opus writers on one
  RTP timestamp interleave into noise rather than mixing. Which one an item is
  is forced by selection in numbered rooms. Legacy requests use metadata,
  ffprobe, and `mode:`. ffprobe still rejects video requests without a picture.
  See the
  [transports explanation](../docs/wiki/src/content/docs/explanation/streambot-transports.md).
- **Streamer** — ffmpeg-driven voice streaming via
  [`@shepherdjerred/discord-video-stream`](../discord-video-stream/), the
  in-repo fork of `@dank074/discord-video-stream` (seekable player, VAAPI
  hardware-encode pipeline, stream observer for metrics). The resolve-time
  ffprobe records how the chosen video stream is meant to be shown (display
  aspect after pixel aspect and rotation, frame rate, interlacing, colour) and
  the audio layout. Video is encoded at that display aspect fitted inside
  `STREAM_WIDTH`×`STREAM_HEIGHT` (a 2.39:1 film plays at 1920×804, a portrait
  clip at 608×1080); Discord letterboxes it. Rotated sources decode to system
  memory so ffmpeg can autorotate them. `STREAM_FPS` is a cap, not a forced
  rate: a source at a standard rate (23.976, 25, 29.97, 50, 59.94, …) encodes
  at that rate, or at the largest whole fraction of it under the cap (60 → 30,
  50 → 25), and Discord is told the same rate. Interlaced sources are
  deinterlaced before the scale (`bwdif`, or `deinterlace_vaapi` on the GPU).
  Sources tagged BT.601 (SD) or full-range BT.709 are converted to BT.709
  limited range in the scale filter and the output is tagged BT.709; untagged
  sources are left as they are. A failed probe keeps the full box, the
  `STREAM_FPS` rate and today's colour handling.
  Audio processing has four default-on, guild-targeted boolean flags, evaluated
  once per playback segment (a seek reuses its segment's options). Setting one to `false` in the `streambot/prod` Flags deployment
  (`toolkit flags` or the Flags UI) restores exactly that part of the old
  `-ac 2 -lfe_mix_level 1` + `volume@internal_lib` stage from the next item:
  - `streambot-audio-dialog-downmix-enabled`: `5.1`, `5.1(side)` and `7.1`
    sources downmix through
    `pan=stereo|FL=FC+0.707*FL+0.5*<surround>|…` (dialogue at unity, fronts
    -3 dB, surrounds -6 dB, LFE dropped) and `alimiter` at -1 dBFS. Measured on
    ffmpeg 7.1.5, dialogue sits 7 dB further forward of the effects than with
    `-ac 2`, and a mix that clipped 399 samples now peaks at -0.4 dBFS. Mono,
    stereo and unknown layouts keep `-ac 2`.
  - `streambot-audio-loudness-normalization-enabled`:
    `dynaudnorm=f=100:g=9:p=0.5:m=5:b=1` ahead of the volume filter on video
    and music. It brings -26 and -6 LUFS inputs to about -16 LUFS for about
    0.5 s of added startup latency. The single-pass `loudnorm` filter was
    rejected: it adds 2.7 s and costs 4-5x the CPU. `acompressor` was rejected
    because it pumps 5-9 dB on transients.
  - `streambot-audio-live-resync-enabled`: Twitch live with timestamp
    rewriting adds `aresample=async=1:first_pts=0`. The demuxer counts audio
    samples while the `-r` video stays constant-rate, so every audio hole used to
    shift lip-sync for the rest of the stream (-0.2 to -2 s on synthetic HLS
    gaps; now within +50 ms).
  - `streambot-audio-track-ranking-enabled`: plays the ffprobe-ranked audio
    track (default disposition, then the subtitle language preference, never
    commentary or audio description while a main track exists, then most
    channels) for every source including music. It also plays the tallest HLS
    video variant that fits `STREAM_HEIGHT`, then the highest
    `variant_bitrate`. Off, sources map the first audio track and the first
    sized video stream as before.
- **Subtitles** — Go Live carries one video track, so subtitles are burned in
  on every pipeline rung (GPU, GPU upload, software). Sidecar and embedded
  tracks compete in one ranking (language, then full over SDH over forced,
  then sidecar, embedded text, embedded image). Automatic selection only burns
  a track in a `subtitles.languages` language or with no language tag; a film
  whose only subtitles are foreign plays without them until someone picks a
  track with 💬 Subtitles or the web remote, which list every track with its
  format. Text tracks are extracted once (cached in `SUBS_CACHE_DIR`) and
  rendered by libass: ASS/SSA keep their styling as `.ass`, with the MKV's
  attached fonts dumped next to them for `fontsdir`; other text formats become
  SRT. Image tracks (PGS, VobSub, DVB) need no extraction: ffmpeg overlays the
  file's own subtitle stream, fitted to the picture. After a seek or resume, an
  image cue that was already on screen at that point is skipped; the next cue
  shows on time. Image sidecars (`.sup`, `.idx`/`.sub`) are not supported.

The playback lifecycle is a pure, unit-tested XState machine; all I/O lives in
invoked actors. `yt-dlp` and `ffmpeg` are system binaries baked into the
Docker image. Prometheus metrics are served on `/metrics` (default port 9466);
the headline signal is `streambot_ffmpeg_speed_ratio`.

The web remote and every play entry point are measured with closed label sets
only (no Discord IDs, names, queries, titles or URLs): `streambot_web_requests_total{route,status_class,code}`,
`streambot_web_request_duration_seconds{route}`,
`streambot_web_commands_total{action,transport,outcome}` (`transport` is the requested
`listen|watch|unspecified`),
`streambot_web_command_duration_seconds{action}`,
`streambot_web_time_to_playback_seconds{transport,source}` (command accepted to the item streaming;
`source` is `sports|music|library|url|search|unknown`;
observed only for items expected to start immediately; pending starts are a 64-entry
in-memory map evicted by size, not by timers),
`streambot_web_logins_total{outcome}`, and
`streambot_play_requests_total{surface,outcome}` (`surface` is
`web|slash|message|voice|card|other`; it counts requests, not tracks, so a
40-track playlist is one request). Each `/api/*` response carries an
`x-trace-id` header when tracing is enabled; `web request`, `web command` and
`web login` log lines and the `streambot.web.request`/`streambot.web.command`
spans share that trace id.

### Usage analytics

When the feature flag `streambot-usage-analytics-enabled` is on (default on),
Streambot sends pseudonymous usage events to first-party analytics:
`streambot_play_requested` (surface, outcome, placement, batch, web-only
selection kind), `streambot_command_used` (web action, outcome, code; plays are
covered by the play event), `streambot_web_signed_in`,
`streambot_search_performed` (source, had_results, latency bucket),
`streambot_station_started` (kind, scope), and `streambot_playlist_action`
(action). Properties are closed sets, booleans or buckets. The distinct id is a
random UUID minted per Discord user and stored only in
`$STATE_DIR/streambot-analytics.sqlite`; the mapping never leaves the process,
and no Discord id, name, guild, channel, title, query or URL is ever sent.
`/api/me` exposes the same UUID as `analyticsId` for the browser tracker.
Captures are counted in `streambot_analytics_events_total{event,outcome}`
(`captured|dropped|disabled|failed`), never block or alter a request, and are
flushed on graceful shutdown. The public write token and ingest URL come from
`ANALYTICS_WRITE_TOKEN` and `ANALYTICS_INGEST_URL` (set by the homelab chart);
startup fails when the flag is on and they are absent. A run with no analytics
destination, such as `bun run smoke` or the CI in-image smoke, sets
`USAGE_ANALYTICS_ENABLED=false`.

### Browser telemetry

The web remote (`src/web/client/telemetry/`) loads the bundled first-party
analytics client only on `streambot.sjer.red`, after `/api/me` returns a
non-null `analyticsId`, and only when the browser sends neither Do Not Track
nor Global Privacy Control; otherwise nothing is sent. It identifies with that
`analyticsId` and talks only to `https://t.sjer.red`, whose public identity
lives in `src/web/shared/analytics-site.json` (checked against
`config/analytics-sites.json` by `scripts/checks/check-analytics-sites.ts`).
It sends only explicit events with closed properties: `$pageview` (route
pattern only, such as `/album/:id`), `streambot_result_chosen` (`kind`,
`rank_bucket`, `offered` — which of Listen and Watch the row showed — and
`button`) and `streambot_error_shown` (`code` from the shared
API code list or the client's own, else `other`; `surface`), plus page leave
and web vitals. Same-site URLs become their origin plus a route pattern;
external URLs become their origin only. Titles, element text, and labels are
dropped.

Browser errors go to the server's own Errors project. `/api/me` carries
`bugsink: { dsn, release, environment }`, the values the server itself reports
under, but only when the DSN is an `https:` URL on a public error ingest host
(`logging.sjer.red` primary, `bugsink.sjer.red` compatibility alias); an internal
or plain-HTTP DSN gives `null`. The client
starts `@sentry/react` with them after sign-in, independent of the analytics
flag. Reports drop query strings, map page URLs to route patterns, keep only
the category of click breadcrumbs, and carry the last API Reference as the
`reference` tag.

The Content-Security-Policy (`src/web/server/http/csp.ts`) is computed once at
start. Scripts stay `'self'` because the analytics client is bundled. On the
production origin `connect-src` includes `https://t.sjer.red`; on any other
origin, where the client never loads the tracker, that origin is absent. The
public Errors ingest origin is added to `connect-src` only when `/api/me` hands out
a DSN.

## Music discovery and playlists

The web remote searches music through a provider chosen by the
`streambot-music-search-provider` feature flag (`youtube-music`, the default, or
`musicbrainz`; any other value is an error). A YouTube Music result is the
playable item: its `music.youtube.com` watch page becomes the source, so there
is no YouTube search-and-match step. The adapter in
[`src/music/youtube-music.ts`](src/music/youtube-music.ts) uses the unofficial
`youtubei.js` (pinned exactly) only to search; yt-dlp still resolves playback.
Every item is validated against a strict schema, and `bun run ytmusic:probe`
runs a few live searches through the adapter and prints counts, latencies and
validation drops, for checking reachability from a deployed pod. It is manual
and never part of CI or the image build.

`GET /api/search/v2?guildId=&kind=&q=` returns one result group per request
(`songs`, `albums`, `artists`, `library`, `videos`, `live`, `history`) as typed
rows with a selection token and the actions (`listen`, `watch`) the viewer may
take, so the client loads groups independently. A song, and an album's whole-album `play`,
offers `listen` with `watch` in `menuActions` (its overflow menu); without music over voice
it offers `watch` alone. `/api/history` items carry the same `actions`/`menuActions` as the
history search row for that item (empty when it cannot be replayed). `GET /api/search/v2/suggest`
returns up to eight typeahead strings, and `GET /api/music/v2/album` and
`/artist` return a header and rows. These draw on their own per-session budget
(600 requests per minute) instead of the 120 that protect commands. A provider
failure returns 503 `music_search_unavailable` for that group only. The browse
pages use `/api/library`, `/api/sports`, `/api/history`, and `/api/playlists`;
`/api/music/matches` lists recordings for a playlist song and `/api/music/artwork`
proxies Cover Art Archive images. Metrics are `streambot_web_search_*` and
`streambot_music_provider_*`; none label a query, title, or id.

Every error `code` the web API can return is listed in `WEB_API_ERROR_CODES`
(`src/web/shared/error-codes.ts`); `WebError` only accepts a listed code and
`test/web/web-error-codes.test.ts` holds `MusicError` to the same list. The wire
`ErrorSchema.code` stays a plain string so an older client parses a newer code.

`/music search`, `/music artist`, and `/music album` browse the MusicBrainz
catalog without consuming a streaming account. A web playlist song offers a YouTube
recording picker. Confident matches use
artist, title, version, and duration; uncertain recordings require a choice.
Catalog metadata and selected YouTube links remain separate in saved sources,
so queue recovery and replay retain the chosen recording.

Use `/play query:artist or song` or `!play artist or song` for quick playback.
Both accept YouTube and public Spotify track, album, and playlist links, with
the same voice-channel authority, transport selection, and cancellable playlist
loading as `/stream play`. Search & links also accepts these links.
Spotify supplies metadata; YouTube supplies playback.
No provider account or credential is required. Public Spotify collections may
expose only a partial list, currently up to 100 tracks; the completion message
reports that limitation. YouTube playlists have no application track cap and
enumerate metadata incrementally. Loading can be cancelled and is bound to the
requester's voice channel, slot, and queue revision. External links create no
saved import or synchronization state.

Every playlist is **Music** or **Video**, chosen when it is made and fixed
after: a Music playlist plays with Listen and a Video playlist with Watch.
Songs and audio files are music; local video files, live games and explicit
video picks are video; a plain link can join either. Adding an item of the
other kind is refused with `playlist_kind`, and a web create without a kind with
`playlist_kind_required`. Discord and legacy saved-queue saves take the kind
their items imply, and the `playlist-kind-v1` migration backfilled existing
playlists the same way (all music → Music, anything else → Video). A playlist
plays whole in its saved order or, with `order: "shuffle"` on the play command,
with only its own items shuffled before they are queued. Its cover is the
owner's pick (`cover` mutation, stored as `cover_item_id`) or else the first
item with any artwork. The page shows its items read-only; the owner's _Edit_
reveals adding, the cover picker, and per-item move and remove.

The Playlists page lists your playlists, then the ones shared in the server,
as covers; its _New playlist_ dialog creates an empty private playlist or
imports one. A playlist can also save a player's current queue (_Save as
playlist_ on the player). The remote imports public Spotify track/album/playlist links and YouTube playlist
links as one-time snapshots, edits ordered tracks, and shares one playlist with
a Discord server. Imported Spotify albums and playlists surface the same public
metadata limitation (currently up to 100 tracks) in the completion notice, while
YouTube playlists enumerate without an application track cap; neither creates a
synchronized external subscription, and importing does not require an active
voice channel. Members can view, play, and make private copies; only the owner
can edit or append imported links. Sharing requires Discord sign-in and current
server membership. Private playlists never appear in the server list. Existing
saved-queue commands use the same SQLite playlist store, including migrated
queues, independently of history recording. `/music playlist` offers list,
show, play, save, import, share, and private commands; `/music web` opens the
browser.

MusicBrainz album covers and Spotify track/album covers follow the song through
saved playlists, queue recovery, web player, and Discord player cards. Playlist
covers use the first track. YouTube thumbnails remain available for media without
catalog artwork; unavailable images retain a neutral placeholder.

`!play` requires **Message Content Intent** under the application's Bot settings
in the Discord Developer Portal. Restart Streambot after enabling it. At login,
Streambot reads the application's granted intent flags and requests message content
only when allowed; otherwise it logs the prerequisite and `/play` remains usable.
Bot/webhook messages and DMs never trigger prefix playback. Message content is
neither logged nor stored as chat history.

Catalog browsing, Spotify links, saved playlists, Radio, and TV Mode have separate
default-on rollout gates in [the typed media gates](src/config/media-features.ts) and
[managed inventory](../feature-flags/src/managed-flag-inventory.json).
Apple Music, Deezer, and Tidal have no integration.
The existing idle disconnect and numbered playback transports still apply.

## Continuous Radio and TV stations

Radio (`/radio start|status|stop`, voice `radio`, and the web remote's station dialog)
and TV Mode (`/tv start|status|stop`, voice `tv`, and the same dialog)
keep a small 2-item lookahead buffered in the room's playback queue:

- **Radio** (`streambot-radio-enabled`) blends room, personal, or server music
  taste with related MusicBrainz, YouTube Mix, and LLM-curated tracks on
  Channel 1 (microphone audio).
- **TV Mode** (`streambot-tv-enabled`) curates Go Live video on Channel 2 (or
  the viewer's selected video slot `2+`) across five presets: `my-mix` (~40%
  continuing/unstarted series, ~30% movies, ~30% watchable YouTube videos),
  `continue-series` (advances multi-season episodes chronologically across
  `S01Efinal -> S02E01`), `sitcoms` (Plex Comedy/Animation episodes up to 45
  minutes, with local filename/folder fallback), `movies`, and `youtube`.
- Because Channel 1 and Channel 2 share the primary userbot lease, a voice room
  can run Radio background audio on Channel 1 alongside TV Mode video on
  Channel 2 simultaneously.
- Explicit listener queue additions raise the queue above the 2-item low-water
  mark and pause station refills until human-queued items finish; `SKIP`
  records skipped identities so stations steer away from skipped media, and
  `CLEAR`, `STOP`, `LEAVE`, or an empty voice room stops the station cleanly.

## Web development

Run `bun run build` before starting a process with web credentials. The production
server serves `dist/web` on the credential bootstrap port, separate from metrics.
For frontend iteration, `bun run web:dev` proxies API requests to that server.

The Vite build produces one page. The remote (`src/web/client/`) owns `/` and its
routes; it reads the room over `/api/room/events`, searches with `/api/search/v2`,
and sends every command to `POST /api/commands`. `webPage()` in
`src/web/server/assets.ts` maps browser paths to that page for both the server and
the Vite dev server; any other path without a file is a 404.

The client is split by concern: the shell, API layer and shared controls at the top
of `src/web/client/`, then `search/`, `media/` (the one row, card and play buttons),
`room/` (room stream, rail, player cards), `pages/` (Home and stations), and one
directory per browse page (`library/`, `playlists/`, `live/`, `history/`, `music/`).
Styles are small per-component files in `styles/` on the tokens in `styles/theme.css`.
Pure logic (command building, reconnect state, position, error wording, search
groups) lives in `.ts` modules with tests under `test/web/client/`.

`bun run e2e/web-local.ts` serves a credential-free acceptance fixture on
`http://127.0.0.1:8080`. Its sign-in simulates Discord and its media I/O is simulated;
the routes, session storage, command service, and playback actor are real. This
fixture is absent from the production image. Use it after `bun run build` to inspect
the library, queue, controls, subtitle picker, and system light/dark themes.

The expanded browsing fixture is `bun run preview:web` (or `bun run test/web/preview.ts`
after `bun run build`) on port 5188; it includes simulated OAuth, music browsing,
private/server playlists, sports artwork, history, and attribution. An optional port
argument or `PORT` environment variable (for example, `bun run test/web/preview.ts 5189`)
isolates concurrent worktrees, and `toolkit screenshot streambot <route>` drives it
automatically.
The preview's room has a Listening and a Watching player with queues, and responses
carry `x-trace-id`. Two preview-only switches change state an open page then
receives over the room stream: `/preview/voice?in=0` (or `1`) leaves or rejoins the
voice channel, and `/preview/listen?enabled=0` (or `1`) turns Listen off so an
already-rendered Listen button shows the server's `listen_disabled` error.

The room endpoints are `GET /api/room` (the viewer's location from Discord voice state,
the shared servers, one player per occupied slot, capacity — including `numbered`, false for
a legacy room, where commands send `playbackChannel: null` — and capability booleans) and
`GET /api/room/events` (the same `RoomSchema` pushed as `text/event-stream`). A room item
that is a track has its song in `title` and its artists in `subtitle`. The stream
sends a `room` event on connect and after every change, `: heartbeat` comments every 20 seconds
(connection keepalive, cleared on close), a terminal `error` event carrying a closed `code`
when authorization fails, and `retry: 3000`; a reconnect receives a fresh snapshot, with no
replay. Streams are capped at 4 per sign-in (`room_stream_limit`) and 200 per process
(`room_stream_capacity`), both HTTP 429. To watch it locally, sign in to the preview with a
cookie jar (`curl -c jar -L http://127.0.0.1:5188/api/auth/discord/start`), then
`curl -N -b jar http://127.0.0.1:5188/api/room/events` while sending commands from a second
shell. Room tests are `test/web/web-room.test.ts` and `test/web/web-room-events.test.ts`;
the fixture's `multiSlotRoom` in `test/web/web-fixture-room.ts` builds Listen, Watch and extra
slots, and `fixture.changes` is the hub the production session manager feeds.

| Bootstrap               | Purpose                                               |
| ----------------------- | ----------------------------------------------------- |
| `WEB_PUBLIC_ORIGIN`     | Exact HTTPS origin, or HTTP localhost for development |
| `DISCORD_CLIENT_SECRET` | Existing command application's OAuth client secret    |
| `WEB_PORT`              | Optional listen port; defaults to `8080`              |

Omitting both origin and secret leaves the web listener absent. Supplying only one
fails startup. OAuth uses `identify guilds` with a callback at
`<WEB_PUBLIC_ORIGIN>/api/auth/discord/callback`. Hashed sessions persist for seven
days in `/state/streambot-web.sqlite`; OAuth access tokens are not persisted.
Media API access uses the default-off `streambot-web-ui-enabled` per-server/user
gate. Pause, resume, and play-now also respect the existing assistant gate.
See the [web remote explanation](../docs/wiki/src/content/docs/explanation/streambot-web-remote.md)
and [activation guide](../docs/wiki/src/content/docs/how-to/enable-streambot-web-remote.md).

When the Support connection is configured, signed-in users can open **Support**
in the remote to file a report or see replies to their own cases. Attaching
playback context is optional and includes only the item's opaque reference
and playback position. Streambot sends requests using its
`SUPPORT_STREAMBOT_TOKEN` credential. The default connection goes to the
in-cluster Support service. The production chart projects the `password`
field from the Homelab vault item `streambot-support` into Streambot.
Activate the Support service and verify its API before deploying the
Streambot connection. For local development, pair the token with a
`SUPPORT_URL` override.

The assistant adds pause, resume, restart, previous, play-now, richer subtitle
selection, favorites, saved queues, “my usual,” and local-series continuation.
The matching slash groups are `/stream playback`, `/stream history`, and
`/stream personal`. Assistant V2 and durable history are independently guarded
by typed feature flags and default off outside their rollout targets.

Sports listings and live sports playback are a separate, default-off Flags
feature. `/stream playback sports` shows today's games in a paginated Discord
embed with live, unconfirmed, and upcoming status. Its private dropdown queues
a live or unconfirmed game in your current voice channel, checking availability
and the sports feature gate again when selected. Browsing does not reserve a
stream bot, and the picker expires after two minutes. Voice can list games on
request, and a game title tries StreamEast before TVSportsLive
unless a provider is named. Listings keep games returned before the request
deadline even when the other provider times out; a timeout with no games still
reports an error. Future events are informational and are never
queued; TVSportsLive posts without a kickoff time are marked unconfirmed and
validated when selected. StreamEast Pro games (cards flagged `data-pro-only`)
stream only to paid subscribers, so they are listed with a Pro label but
cannot be selected in the web picker, the Discord menu, or a search; a watch
page whose every stream is Pro gets the same Pro-only reply instead of the
generic provider error. Playback uses the stable provider page as the source
identity. A queued sports recipe contains only the stable event and selected
server identity. Validation opens a temporary media session, probes it, then
closes it. Actual playback prepares a fresh session and closes it on completion,
failure, cancellation, or replacement.

StreamEast resolves the free server links advertised on the event's watch page. Resolution
tries free servers for the same event and confirms audio and video with ffprobe
before selecting one. The provider adapters handle direct HLS, loader-backed HLS,
and ClearKey CENC media carried by HLS or DASH. A loopback relay normalizes
provider resources for FFmpeg; DASH audio and video may use independent keys.
Other providers retain their approved embedded-player resolution.
Signed media URLs, headers, and content keys stay in the disposable media session,
outside queue snapshots and media history. Provider failures use bounded error
categories and listener messages instead of exposing raw responses. Live sports
offer play, skip/stop, and volume controls only. The bot needs the
[browser service](../browser/README.md)'s `BROWSER_URL` and
`BROWSER_TOKEN_STREAMBOT`; the homelab deployment supplies the service address
and Streambot's own 1Password-backed token.

The browser service lets Streambot's media adapters inspect network responses
in Streambot's own profile. The browser's private-network firewall stays in
force. See
[`sports-service.ts`](src/sports/sports-service.ts) for matching,
[`sports-resolver.ts`](src/sports/sports-resolver.ts) for runtime resolution,
and the [managed flag inventory](../feature-flags/FLAG-INVENTORY.md) for rollout
scope.

Competitive LoL is available through the **LoL Esports** sports provider. It
lists official LCK, Worlds, MSI, First Stand, LPL, LEC, and LCS series for today
or the next seven days. Web dates use the viewer's timezone. Voice can ask for
a team's next match, and `/stream playback sports provider:lolesports range:week`
opens the Discord picker. Official English YouTube broadcasts are preferred;
Twitch is tried when YouTube cannot supply live audio and video. Twitch playback
normalizes timestamps across stitched-ad/live HLS discontinuities and uses GPU
decode/upload to tolerate frame-format changes; retries reconnect at the live
edge instead of seeking into the new session. Riot event IDs
keep different series distinct even when they share one broadcast channel.
Choose LoL series through the sports catalog; pasted LoL match-page links point
you back to the live listing. Seven-day schedules are available only for LoL;
other sports providers list today's events.
Match cards show official team and competition logos. Live cards also carry the
official broadcast thumbnail; upcoming series use their team matchup artwork.
Artwork persists with the event so queues and history keep the same match identity.

Upcoming LoL series can be scheduled once from web or Discord. Scheduling captures
the requester's current voice channel and selected video slot (2 in automatic
mode). The series starts only while live, with a human listener, valid channel
permissions, an idle slot with an empty queue, and available bot capacity. It ends
when Riot marks the series complete. Cancellation and manual stop prevent another
automatic start; other queued media and video slots are preserved.
An explicit new scheduling request can reserve a previously cancelled or failed
upcoming series again; its earlier schedule remains in history. Use the web's
**Your scheduled series**, `/stream playback sports-schedules`, and
`/stream playback sports-cancel id:...` to inspect or cancel your schedules.

Schedules persist independently of playback history. Temporal's declarative
`streambot-lol-playback` Schedule invokes the isolated `streambot` Activity queue
and Streambot's authenticated internal listener. The Schedule starts paused;
activate it only after the dedicated worker and listener are healthy. The
`streambot-lol-esports-enabled` and `streambot-lol-autoplay-enabled` gates default
on in production and require the existing sports gate. Beta environment overrides do not
represent a deployed beta service. `STREAMBOT_SCHEDULER_TOKEN` is credential
bootstrap; the homelab projects its dedicated 1Password item into the two consumers.
Sports listings are cached per provider (StreamEast, TVSportsLive, LoL Esports):
a listing under 90 seconds old is served as-is, one up to 15 minutes old is served
while a shared background render replaces it, and older listings wait for a fresh
render. Every caller shares one in-flight render per provider, so one provider's
Cloudflare loop no longer delays another's games. The `streambot-sports-refresh`
Schedule calls the same internal listener's `/internal/sports/refresh` every two
minutes from 06:00 to 00:59 Pacific, which keeps the cache and browser warm.
Launching an event reuses its rendered watch pages and last working server for 90
seconds between preflight and playback, and preflight reuses the validation
ffprobe instead of probing the live input again.
The package's `e2e:sports` harness accepts `E2E_LOL_LEAGUE=worlds` (or another
supported league) instead of `E2E_SPORTS_URL` and does not need the browser for LoL.

Active playback sessions also expose an end-to-end voice diagnostic path. Each
wake candidate owns one correlated trace from Discord receive and local
verification through OpenAI, tool execution, reply drain, and terminal
outcome. Structured stdout logs carry the active trace and span IDs and are
also exported to Loki; controlled spans are exported to Tempo. The OpenAI SDK's
own tracing remains disabled.

When private capture storage is enabled, every wake candidate queues either its
local-verifier window or its full accepted utterance as 16 kHz mono WAV. An
admin in an active playback session can also capture the exact decoded input
that reached the wake detector:

```text
/stream voice-debug start [duration]  # default 60 seconds; 10–300
/stream voice-debug status
/stream voice-debug stop
```

Captures live in the private `streambot-voice-captures` bucket for 90 days.
Audio objects upload first and `manifest.json` uploads last as the commit
marker. Capture or telemetry outages never delay or fail a voice command;
invalid required startup configuration still fails fast. See the
[voice reference](../docs/wiki/src/content/docs/reference/streambot-voice.md)
and the
[diagnostic how-to](../docs/wiki/src/content/docs/how-to/diagnose-streambot-voice.md).

This package is a ground-up rewrite behaviorally inspired by
`ysdragon/StreamBot` — no upstream source is copied. [FORK.md](FORK.md)
documents the attribution and the deliberate divergences (state machine over
mutable flags, bot/userbot split, no web UI, branded types, VAAPI encoding).

## Playback diagnostics

The Streambot Grafana dashboard separates encoder progress, sender timing and
Discord peer feedback. None of these establishes whether a particular viewer
decoded and displayed every frame.

| Signal                                                                              | Meaning                                                                                                                                                                                             |
| ----------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `streambot_ffmpeg_speed_ratio`                                                      | Media seconds produced per wall-clock second. Around 1.0 is expected with the readrate cap; it does not measure spare encoder capacity.                                                             |
| `streambot_stream_live`                                                             | Owned per-`hardware` gauge: `1` while an active segment on that path reads a live source, `0` when seekable, and absent when idle.                                                                  |
| `streambot_send_interval_seconds`                                                   | Time between submissions to the native transport. Excludes the startup burst. It ends before native RTP pacing and network delivery.                                                                |
| `streambot_source_idle_seconds`                                                     | Time the paced sender was ready without another encoded packet. Correlate with queues and encoder progress before attributing it to encoding or source I/O.                                         |
| `streambot_send_lateness_seconds`                                                   | Per-frame delay against the sender schedule. Histogram buckets retain short delays after the instantaneous lag gauge recovers.                                                                      |
| `streambot_send_gaps_total`, `streambot_source_starvations_total`                   | Counts of paced send intervals and source-idle periods exceeding 200 ms. Useful for rare gaps that percentiles hide.                                                                                |
| `streambot_demux_interval_seconds`                                                  | Encoded packet cadence at the demux boundary, including downstream backpressure and startup. It does not isolate encoder production time.                                                           |
| `streambot_encoded_packet_bytes`                                                    | Encoded packet sizes split into audio, video keyframes and delta frames, before RTP fragmentation.                                                                                                  |
| `streambot_ffmpeg_frames_total`                                                     | ffmpeg progress deltas for produced, duplicated and dropped frames. Duplication is distinct from network packet loss.                                                                               |
| `streambot_video_receiver_fraction_lost`, `streambot_video_receiver_jitter_seconds` | RTCP receiver-report observations from the Discord peer. They describe the sender-to-peer leg, not each viewer.                                                                                     |
| `streambot_video_feedback_total`, `streambot_video_nack_packets_total`              | Peer feedback message counts and packets requested by NACK, including repeated requests. Requests do not prove successful retransmission.                                                           |
| `streambot_video_submissions_total`                                                 | Video-frame handoff attempts by outcome. Submitted means the native send call was invoked, not confirmed delivery. Other outcomes expose frames discarded before submission or a thrown send error. |
| `streambot_video_receiver_last_report_timestamp_seconds`                            | Latest valid receiver-report time across active pipelines. Zero means none; one fresh pipeline does not establish freshness for all concurrent videos.                                              |

Histograms and counters retain excursions between the 30-second Prometheus
scrapes. Sender timing excludes the initial burst; demux timing includes it.
Missing receiver reports stay absent rather than appearing as zero loss.
Bounded playback anomaly logs and spans correlate through an opaque pipeline
identifier and command epoch. These identifiers are log/trace metadata, never
metric labels; diagnostics omit media URLs, paths and Discord identities.

Contributor query examples from the repository root:

```bash
toolkit prom query 'sum by (kind) (increase(streambot_send_gaps_total[5m]))'
toolkit prom query 'sum by (kind) (increase(streambot_source_starvations_total[5m]))'
toolkit prom query 'sum by (type) (rate(streambot_video_feedback_total[5m]))'
toolkit prom query 'time() - (streambot_video_receiver_last_report_timestamp_seconds > 0)'
toolkit loki query '{service_name="streambot"} |= "playback timing anomaly"' --since 30m --limit 50
```

For an intermittent freeze, preserve its timestamp and compare the sender
histograms, peer-report freshness and Discord viewer statistics over the same
window. Healthy sender metrics with missing or stale peer reports leave the
delivery leg unresolved.

## Commands

```bash
bun run dev              # watch mode
bun run start            # run once
bun run test             # unit tests (machine, config, sources) — no ffmpeg needed
bun run test:integration # real-ffmpeg media/subtitle tests (uses FFMPEG_PATH / ffmpeg-full, or Docker --target smoke fallback on macOS)
bun run e2e              # live e2e against the dedicated test Discord server
bun run e2e:sports       # manual live sports browser → Discord Go Live check
bun run e2e:voice-recovery # live voice-loss recovery e2e
bun run typecheck
bun run lint
bun run docker:build     # build lean production image streambot:dev (repo-root build context)
bun run smoke            # build --target smoke (integration + voice-smoke) and verify lean streambot:dev boot
```

Measure local sender pacing without Discord credentials using real ffmpeg,
native demuxing, and the production software playback options:

```bash
bun e2e/pacing-local.ts 60 regular
bun e2e/pacing-local.ts 60 discontinuous
bun e2e/pacing-local.ts 60 live
bun e2e/pacing-local.ts 60 live-ungated
```

`live` serves a local live HLS playlist shaped like Twitch's (2 s segments
published at realtime, a sliding window) that stalls once for 5 s, and plays it
with the production `stream.liveBufferMs` rebuffer cushion. `live-ungated`
plays the same input without the cushion. Compare `gapsOver200msAfterStall`:
the gated pacer recovers with one rebuffer, while the ungated one keeps sending
each segment as a burst.

The probe loops generated 1080p video at real time, records audio/video send
intervals and drift after the configured startup burst, and discards frames at
the network boundary. `discontinuous` exercises timestamp normalization; it
does not introduce an actual HLS discontinuity. An optional final `flush`
argument compares per-packet mux flushing locally. System ffmpeg must support
H.264, AAC, and Opus. These measurements exclude GPU and Discord delivery.

The live e2e runs need real tokens and test-guild IDs via environment.
`e2e:sports` additionally needs `E2E_SPORTS_URL`, `BROWSER_URL`, and
`BROWSER_TOKEN_STREAMBOT`; `E2E_BROWSER_PROFILE` selects a separate
`streambot-*` browser profile. Run it
against an empty voice channel while that event's HLS
stream is available. It checks browser discovery, ffprobe, and actual Discord
audio/video sends, then leaves the channel. See
[AGENTS.md](AGENTS.md) for the small set of always-on package constraints and
the linked wiki pages above for voice architecture and diagnostics.
