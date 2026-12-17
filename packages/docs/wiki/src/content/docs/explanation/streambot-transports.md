---
title: Streambot playback transports
description: Why Streambot sends music over the userbot's ordinary voice connection and keeps video on Go Live, and what that split costs.
---

Streambot shares one userbot between microphone audio and Go Live video, with independent playback
slots inside each Discord voice channel.

A Discord account joins one voice channel at a time. Its ordinary voice connection can carry
microphone audio while a separate Go Live connection carries a film and its soundtrack. Sharing
that account saves scarce pool capacity without combining the two playback clocks or queues.
The ownership boundary lives in
[`SessionManager`](https://github.com/shepherdjerred/monorepo/blob/main/packages/streambot/src/session/session-manager.ts).

## Why channels are numbered

The number identifies a playback slot, rather than a Discord voice channel. Channel 1 carries mic
audio, channel 2 carries Go Live on the same account, and higher numbers lease additional accounts.
Several films can therefore coexist in one voice channel, while only one media queue writes to
the mic. Every film keeps its own soundtrack.

Continuous stations follow the same transport split by default. Radio targets channel 1 on the
voice microphone, while TV Mode targets channel 2 on Go Live video. One room can therefore keep
background music running alongside a continuous TV stream on a single primary userbot.

Selection belongs to the speaker and their current voice channel. Changing focus consumes no
account and never starts playback. Explicit selection makes an ordinary YouTube request predictable:
channel 1 extracts audio; a video channel requires a picture. Transport follows the selected slot,
so a spoken “watch” cannot silently create a stream on another account. The command boundary is
[`PlaybackCommandService`](https://github.com/shepherdjerred/monorepo/blob/main/packages/streambot/src/commands/playback-command-service.ts).

A slot number remains stable while neighboring streams start or stop. Player cards also carry an
instance identity, preventing an old card from controlling a replacement playback in the same slot.
Each room has one assistant, which follows the primary account when available and otherwise an
active video account. Ownership transfers after the current reply drains.

## Why a room owns the account lease

Independent players own their clocks, seeking, volume, producer failures, and queues. The room owns
shared connections and account allocation. Stopping a film must leave concurrent mic audio connected;
a Go Live failure must not disconnect the ordinary voice connection.

An account remains unavailable to other voice channels until its final playback and assistant turn
release the lease. Manual moves transfer the account's slots together. Conflicting destination slots
stop the moved playback, preserving the playback already there. These rules are enforced by
[`SessionManager`](https://github.com/shepherdjerred/monorepo/blob/main/packages/streambot/src/session/session-manager.ts).

Recovery stores all room slots in one atomic snapshot. Original sources are resolved again on
restart, since signed media URLs expire. Audio and video restore independently while reacquiring a
shared primary account. Existing mixed queues retain their transport behavior until they finish,
which prevents a rollout change from reinterpreting queued requests.

## The problem with one transport

Every item used to take the same route: an ffmpeg pipeline encoding H.264 through VAAPI into a Go
Live stream, built by
[`prepareStream`](https://github.com/shepherdjerred/monorepo/blob/main/packages/discord-video-stream/src/media/newApi.ts). That is the right shape for a film and the wrong shape for a song.

A three-minute track paid for a full video encode and a second WebRTC connection to carry content
with no picture. It also consumed one of the
[pooled userbot accounts](https://github.com/shepherdjerred/monorepo/tree/main/packages/streambot/src/pool), which are scarce — the pool's size is
what bounds how many servers can listen at once.

## What each transport is

Discord exposes two ways for a user account to emit media, and they differ in what the client shows.

|               | Music                         | Video                                |
| ------------- | ----------------------------- | ------------------------------------ |
| Connection    | the ordinary voice connection | a separate Go Live connection        |
| Speaking flag | `1`, microphone               | `2`, soundshare                      |
| Client shows  | a green ring on the avatar    | a watchable stream tile              |
| ffmpeg        | audio only, `-vn`             | decode, scale, tonemap, H.264 encode |

The microphone semantics come free.
[`BaseMediaConnection`](https://github.com/shepherdjerred/monorepo/blob/main/packages/discord-video-stream/src/client/voice/BaseMediaConnection.ts)
sends speaking flag `1`, and only
[`StreamConnection`](https://github.com/shepherdjerred/monorepo/blob/main/packages/discord-video-stream/src/client/voice/StreamConnection.ts)
overrides it to `2`, so routing through the voice connection is already what a person talking
sounds like to every client in the channel.

```mermaid
flowchart TB
  accTitle: Streambot playback transports
  accDescr: Channels 1 and 2 share one userbot. Channel 1 sends microphone audio through its voice mixer while channel 2 sends video and its soundtrack over Go Live. Higher channels use additional userbots in the same voice channel.
  subgraph P[Primary userbot]
    S1[Channel 1] --> A[Audio-only ffmpeg]
    S2[Channel 2] --> V[Video ffmpeg]
    A --> M[Voice audio mixer]
    M --> VC[Voice connection]
    V --> GL[Go Live connection]
  end
  subgraph H[Additional userbots]
    SN[Channels 3+] --> VH[Video ffmpeg]
    VH --> GH[Go Live connections]
  end
  VC --> C((Voice channel))
  GL --> C
  GH --> C
```

## Why one component owns the outbound audio

The voice connection carries a single RTP timestamp sequence, one packetizer and one SSRC, all
owned by
[`WebRtcConnWrapper`](https://github.com/shepherdjerred/monorepo/blob/main/packages/discord-video-stream/src/client/voice/WebRtcWrapper.ts). Two
writers on it do not mix — they interleave two Opus streams into noise.

That matters because the voice assistant already speaks over this connection. Music arriving as a
second writer would corrupt both, and neither writer would see an error.

So a single mixer owns every outbound frame. It forwards Opus untouched while nothing is
attenuating, and only decodes, applies gain and re-encodes while the assistant is speaking over a
track. An Oxlint rule in
[`oxlint.config.ts`](https://github.com/shepherdjerred/monorepo/blob/main/packages/streambot/oxlint.config.ts)
rejects any other reference to `sendAudioFrame`, because the failure it prevents is silent.

## The failure mode worth knowing

An audio frame can be dropped before it reaches the wire. If no audio packetizer is installed,
[`sendAudioFrame`](https://github.com/shepherdjerred/monorepo/blob/main/packages/discord-video-stream/src/client/voice/WebRtcWrapper.ts) returns
`false` rather than raising.

The pacer keeps feeding frames at realtime and playback reports a normal end. A four-minute song
plays to complete silence and every layer above calls it a success.

Two things guard against it. The send path now reports whether a frame reached the transport, and a
watchdog fails the segment when frames stop landing while ffmpeg is still producing.

Each refused frame also records why: the transport is not connected (`not_ready`), no packetizer
is installed (`no_packetizer`), or DAVE has no sender key yet (`dave_pending`). The send stall
carries the last reason into its log line.

### Why a stall in an empty room holds

Discord can stop accepting audio once the last listener leaves a channel. To the watchdog that
looks like any other send stall, and the bounded crash retry used to treat it as one. Each retry
stalled again, the item was marked failed, and the queue advanced. Two or three queued tracks were
lost before the 30-second alone timer ended the room.

A send stall in a room with no human listener is therefore a hold, whatever the drop reason. The
room's occupancy comes from the same voice-state watcher that runs the alone timer. A hold keeps the
current item and spends no retry. The alone timer still ends the room, and if someone rejoins and
frames land again, the item simply continues. With anyone listening, every send stall takes the
bounded retry as before, and an ffmpeg stall always does. The decision lives in
[`stall-report.ts`](https://github.com/shepherdjerred/monorepo/blob/main/packages/streambot/src/streamer/stall-report.ts).

## Why Go Live stays up between items

Discord shows a Go Live stream as a tile that ends when the stream stops. Every video segment used
to open its own stream and stop it at the end. Viewers therefore watched the stream end and a new
one start between two items, after a subtitle change, and on every crash retry. A seek already
avoided that by restarting ffmpeg on the same connection.

A slot now keeps one stream across consecutive segments through the fork's
`GoLiveStreamLease` in the
[fork's media layer](https://github.com/shepherdjerred/monorepo/tree/main/packages/discord-video-stream/src/media).
Between items the tile holds the last frame. A new picture size or frame rate is re-sent as video
attributes on the live stream. A codec change cannot reuse the packetizer, so it recreates the
stream and logs why. The quiet gap is added to both RTP clocks, so receivers see a pause rather than
jitter.

The stream ends when the slot has nothing left to play, when a legacy queue moves to music, and on
stop, leave, teardown or voice loss. The account's music slot never ends it.

## Why Go Live asks viewers to buffer

A film has no use for interactive latency, but the fork's packetizer advertises one. It sends
the RTP playout-delay extension with a minimum of 0 and, by default, a maximum of 100 ms. A
libwebrtc receiver reads `min = 0, max <= 500 ms` as a
[low-latency stream](https://webrtc.googlesource.com/src/+/07ea9cc4a1/modules/video_coding/timing/timing.cc)
and renders each frame the moment it decodes. Delivery jitter or a retransmitted packet then shows
as a hitch on screen, even when streambot sent every frame on schedule.

Go Live therefore advertises a ceiling above that threshold
([`stream.videoPlayoutDelayMaxMs`](https://github.com/shepherdjerred/monorepo/blob/main/packages/streambot/src/config/schema.ts),
1 s by default). The receiver still sizes its buffer from measured jitter, so a clean network pays
little extra delay, and the headroom absorbs bursts. It is also where the `readrateInitialBurst`
pre-roll has to land to cushion slow encoder moments. The voice connection carries no video, so
music never sets it.

## Why live sources rebuffer instead of catching up

A seekable file can be read ahead, so when the send pacer falls behind its schedule it skips sleeps
until it catches up. A live broadcast cannot: an HLS source only publishes media at realtime, and
ffmpeg polls its playlist up to a segment late. After one upstream stall the pacer stays behind for
the rest of the stream. It then forwards each segment the moment it arrives, a burst of two seconds
of frames followed by a gap, and viewers see steady stutter even though the receiver buffers up to
a second.

Sports, LoL, and yt-dlp `is_live` sources are therefore marked live. Their Go Live pipeline shares
one rebuffer hold between its audio and video streams
([`LiveScheduleGate`](https://github.com/shepherdjerred/monorepo/blob/main/packages/discord-video-stream/src/media/LiveScheduleGate.ts)).
When a frame goes out more than 250 ms late after the pacer sat waiting for it, both streams hold for
[`stream.liveBufferMs`](https://github.com/shepherdjerred/monorepo/blob/main/packages/streambot/src/config/schema.ts)
(4 s by default, tunable through the `streambot-live-buffer-ms` flag) and then pace from a fresh
anchor. The source's ordinary delivery jitter then drains
that cushion instead of the screen. Each rebuffer is one freeze, counted by
`streambot_live_schedule_events_total`. Lateness while frames are already queued, such as a GC pause,
re-anchors without a hold, as does a forward timestamp jump left by segments that expired from the
playlist.

## Why probing still matters

Selection settles transport, but cannot create a video track that the source lacks.
[ffprobe](https://github.com/shepherdjerred/monorepo/blob/main/packages/streambot/src/sources/probe.ts)
validates the actual media. A video slot rejects audio-only media rather than quietly writing it to
the mic, and sports require a video slot. This preserves both the speaker's selection and the room's
single mic writer.

Legacy mixed queues still classify each item using metadata and probing. Their explicit video
requests also require a picture. The authoritative boundary remains
[`resolveSource`](https://github.com/shepherdjerred/monorepo/blob/main/packages/streambot/src/sources/resolve.ts).

## Related

- [Streambot voice assistant](/explanation/streambot-voice/) — the other consumer of this voice
  connection, and why its audio has to share the mixer.
