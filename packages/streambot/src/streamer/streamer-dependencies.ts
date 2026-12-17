import { createSeekablePlayer } from "@shepherdjerred/discord-video-stream";
import { audioProcessingFlags } from "@shepherdjerred/streambot/config/media-features.ts";
import { createStreamObserver } from "@shepherdjerred/streambot/observability/stream-observer.ts";
import { createGoLiveLease } from "@shepherdjerred/streambot/streamer/go-live-continuity.ts";
import { joinStreamerVoice } from "@shepherdjerred/streambot/streamer/join-voice.ts";
import type { StreamerDependencies } from "@shepherdjerred/streambot/streamer/streamer-types.ts";

/** Every streamer seam, with the production implementation wherever a test supplied none. */
export function withDefaultStreamerDependencies(
  deps: StreamerDependencies,
): Required<StreamerDependencies> {
  return {
    createPlayer: deps.createPlayer ?? createSeekablePlayer,
    createObserver: deps.createObserver ?? createStreamObserver,
    joinStreamerVoice: deps.joinStreamerVoice ?? joinStreamerVoice,
    audioProcessingFlags: deps.audioProcessingFlags ?? audioProcessingFlags,
    createGoLiveLease: deps.createGoLiveLease ?? createGoLiveLease,
  };
}
