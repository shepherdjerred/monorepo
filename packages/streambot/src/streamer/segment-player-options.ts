import type {
  GoLiveStreamLease,
  PrepareStreamOptions,
  SeekablePlayerOptions,
} from "@shepherdjerred/discord-video-stream";
import type { Config } from "@shepherdjerred/streambot/config/schema.ts";
import type { ResolvedSource } from "@shepherdjerred/streambot/machine/types.ts";
import type { MusicAudioPort } from "@shepherdjerred/streambot/streamer/audio-ports.ts";
import { buildGoLivePlayOptions } from "@shepherdjerred/streambot/streamer/prepare-options.ts";
import type { StreamObserverFactory } from "@shepherdjerred/streambot/streamer/streamer-types.ts";

/**
 * One segment's player options: prepare + play, and — for Go Live — the account's stream lease, so
 * consecutive video segments send on the same stream instead of ending it and opening another.
 */
export function segmentPlayerOptions(input: {
  readonly stream: Config["stream"];
  readonly resolved: ResolvedSource;
  readonly prepare: Partial<PrepareStreamOptions>;
  readonly observer: ReturnType<StreamObserverFactory>["observer"];
  readonly musicPort: MusicAudioPort | null;
  readonly goLive: GoLiveStreamLease;
}): SeekablePlayerOptions {
  const { musicPort, observer } = input;
  return {
    ...(musicPort === null ? { streamLease: input.goLive } : {}),
    prepare: { ...input.prepare, observer },
    play: {
      // "voice" sends over the normal voice connection with plain microphone semantics and
      // touches nothing on it — no signalVideo, no setSpeaking, no createStream/stopStream —
      // because the assistant is sharing that connection and this segment only borrows it.
      // The burst has to match `prepare.readrateInitialBurst` on both sides: the pacer
      // free-runs until that many seconds of pts have been sent, pushing the ffmpeg-side
      // burst into the receiver's jitter buffer rather than holding it in local queues. Only
      // Go Live sets one — see `buildMusicPrepareOptions` for why the voice path stays paced
      // until someone has profiled it — so the two travel together in one branch. The playout
      // ceiling rides with them: it is the receiver headroom that burst lands in, and the
      // voice connection carries no video for it to apply to.
      ...(musicPort === null
        ? buildGoLivePlayOptions(input.stream, input.resolved)
        : { type: "voice" as const, audioSink: musicPort }),
      observer,
    },
  };
}
