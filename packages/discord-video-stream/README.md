# @shepherdjerred/discord-video-stream

A vendored fork of [`@dank074/discord-video-stream`](https://github.com/dank074/Discord-video-stream)
`6.0.0`, maintained in this monorepo so the streaming bots (`streambot` and
`arcade`, which runs the Pokémon and Mario Kart backends) share one source of truth.

Upstream is licensed ISC (declared in its `package.json`; the repo ships no `LICENSE`
file). The ISC text and original copyright are retained in [`LICENSE`](./LICENSE).

## How this fork differs from upstream

1. **Seekable player** (`src/media/player.ts`) — `createSeekablePlayer()` wraps
   `prepareStream` + `playStream` and exposes `seek(seconds)`. Seek restarts ffmpeg with an
   input `-ss` offset and re-attaches the demux → `VideoStream`/`AudioStream` pipeline onto the
   **same** Go-Live connection, so the Discord stream is not torn down (no visible blip).
   `prepareStream` also gains a first-class `startTime` option for input seeking.
2. **Lazy `sharp` import** (`src/media/newApi.ts`) — `sharp` is loaded on first use via a runtime
   `require` instead of a top-level `import`, because eagerly loading its native binding crashes
   on some bun / global-cache layouts. Previously carried as a committed bun patch in the consumer
   packages; now baked into source. `sharp` is only used by the optional stream-preview path.
3. **`subtitleBurn` option** (`src/media/newApi.ts`, graphs in `src/media/videoGraph.ts`) —
   `prepareStream` composes the subtitle burn into its own video graph instead of a raw `-vf` in
   `customFfmpegFlags` clobbering the built-in scale. A text file (`{ path, fontsDir? }`) is rendered
   by libass: a `subtitles=` filter after the HDR tonemap on the software path, or a transparent
   BGRA canvas uploaded and blended with `overlay_vaapi` on the GPU pipeline; either way
   PTS-compensated for `startTime`. `fontsDir` adds an ASS track's attached fonts. An image track
   (`{ kind: "image", subtitleStreamIndex }`: PGS, VobSub, DVB) overlays the input's own
   `0:s:<i>` stream, rate-limited with `fps=` ahead of `scale`/`hwupload` (so FFmpeg's
   `sub2video_heartbeat` on high-packet-rate audio tracks like TrueHD cannot flood the overlay
   with full-HD BGRA frames/surfaces) and fitted to the picture — `overlay` on the software path,
   `hwupload` + `overlay_vaapi` on the GPU pipeline. The input `-ss` seeks that stream with the
   video, so it needs no compensation, but a cue already on screen at the seek point is not
   redrawn.
4. **Voice-gateway close surfacing** (`src/client/voice/BaseMediaConnection.ts`) — every voice ws
   close is logged (`conn` namespace) with its close code, and a non-resumable close now emits a
   typed `close` event (`MediaConnectionCloseInfo { code, canResume, deliberate }`, where
   `deliberate` marks Discord's 4014 "disconnected") so consumers can distinguish a moderator
   disconnect from transient session loss. Upstream discards the code and dies silently. The close
   handler also bails when the close was locally initiated via `stop()` — upstream treated its own
   code-1000 close as resumable and spawned a phantom resume socket after every normal stop — and
   the websocket is created through a `protected createWebSocket()` seam so tests can inject a fake.
5. **DAVE media readiness** (`src/client/voice/BaseMediaConnection.ts` and `WebRtcWrapper.ts`).
   Preparing a transition installs Davey's receive keys. Transition zero also activates the outbound
   key immediately. For other transitions, the gateway activates it on Discord's execute message.
   Outgoing Opus and video wait for the outbound key when DAVE encryption is required.

`prepareStream` / `playStream` keep their upstream public behavior; the rawvideo bots
(`discord-plays-*`) use them unchanged.

Of the `src/media` exports, `StreamObserver.ts`, `letterbox.ts`, `videoGraph.ts`, and
`player.ts` are fork-local additions (they do not exist in upstream `6.0.0`);
`LibavDemuxer.ts`, `newApi.ts`, and the `encoders/` presets (`nvenc`, `vaapi`, `software`,
`merge`) come from upstream.

## Consumption

Consumed as TypeScript source via bun (`exports.default` → `src/index.ts`); `tsc` consumers read
the generated `dist/*.d.ts` (run `bun run build` — declaration-only emit). It is a `file:` workspace
dependency, not published to npm.

## Native test prerequisites

The HLS discontinuity regression requires `ffmpeg` on `PATH`, matching the
system executable used by hosted consumers. CI provisions it in the toolchain
image. The `ffmpeg-static` Linux build crashes when opening this MPEG-TS HLS
fixture, so it cannot exercise the timestamp normalization path. The other
native demux fixtures continue to use the pinned static executable.

Demux teardown interrupts the native reader and waits for the packet iterator
to finish before closing its filters and format context. This keeps extraction
errors from releasing FFmpeg resources while a background read still uses them.
