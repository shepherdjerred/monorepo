import type {
  MediaConnectionCloseInfo,
  ReceivedVoiceAudio,
  Streamer,
  VoiceJoinOptions,
  VoiceReceiveObserver,
} from "@shepherdjerred/discord-video-stream";
import type { JoinVoiceInput } from "@shepherdjerred/streambot/machine/types.ts";
import type {
  VoiceCloseInfo,
  VoiceCloseTracker,
} from "@shepherdjerred/streambot/streamer/voice-close-source.ts";
import { createVoiceCloseTracker } from "@shepherdjerred/streambot/streamer/voice-close-source.ts";
import { getErrorMessage } from "@shepherdjerred/streambot/util/errors.ts";
import { logger } from "@shepherdjerred/streambot/util/logger.ts";
import { withVoiceSpan } from "@shepherdjerred/streambot/observability/tracing.ts";

const log = logger.child("streamer");

function throwIfVoiceJoinAborted(signal: AbortSignal | undefined): void {
  if (signal === undefined) {
    return;
  }
  if (!signal.aborted) {
    return;
  }
  throw signal.reason instanceof Error
    ? signal.reason
    : new Error("Voice join aborted");
}

function onConnectionAudioError(error: Error): void {
  log.warn("Discord voice receive failed", { error: getErrorMessage(error) });
}

/**
 * The options one voice join is made with, built separately from the join so the invariants below
 * can be asserted without a live Discord client.
 *
 * `sendAudio` is unconditional, and separate from `receiveAudio` on purpose. The audio packetizer is
 * installed on `receiveAudio || sendAudio`; without one `sendAudioFrame` drops every frame and
 * returns false, so a song would be inaudible whenever the voice assistant is disabled. It cannot be
 * derived from the first item's kind either — the join happens before anything is resolved, and a
 * queue may alternate between music and video. `receiveAudio` is left alone because it separately
 * drives the SDP direction, the gateway `self_deaf` state, and where the receive chain is rooted.
 */
export function buildVoiceJoinOptions(options: {
  receiveAudio: boolean;
  receiveObserver: VoiceReceiveObserver | null;
}): VoiceJoinOptions {
  return {
    receiveAudio: options.receiveAudio,
    sendAudio: true,
    ...(options.receiveObserver === null
      ? {}
      : { receiveObserver: options.receiveObserver }),
  };
}

export async function joinStreamerVoice(options: {
  streamer: Pick<Streamer, "joinVoice" | "voiceConnection">;
  input: JoinVoiceInput;
  receiveAudio: boolean;
  now: () => number;
  user?: string | undefined;
  onClose: ((info: VoiceCloseInfo) => void) | null;
  onAudio: ((audio: ReceivedVoiceAudio) => void) | null;
  receiveObserver: VoiceReceiveObserver | null;
  /** Lease cancellation. The playback machine's own signal is not this one. */
  signal?: AbortSignal;
}): Promise<VoiceCloseTracker> {
  throwIfVoiceJoinAborted(options.signal);
  await withVoiceSpan(
    "streambot.voice.transport_join",
    {
      "discord.guild_id": options.input.guildId,
      "discord.channel_id": options.input.channelId,
      "streambot.voice.receive_audio": options.receiveAudio,
    },
    async () => {
      await options.streamer.joinVoice(
        options.input.guildId,
        options.input.channelId,
        {
          // Built by the exported function above rather than inline, so the test that pins
          // `sendAudio: true` is pinning the object this call actually makes.
          ...buildVoiceJoinOptions(options),
          ...(options.signal === undefined ? {} : { signal: options.signal }),
        },
      );
    },
  );
  const connection = options.streamer.voiceConnection;
  if (connection === undefined) {
    throw new Error("voice connection missing after joinVoice resolved");
  }
  const activeConnection = connection;
  // Surface Discord-side connection deaths (the fork emits `close` for non-resumable,
  // remotely-initiated closes). VoiceConnection also relays its active Go-Live child's close,
  // so this one observer covers either transport without a listener-installation race.
  function detach(): void {
    activeConnection.off("close", onConnectionClose);
    activeConnection.off("audio", onConnectionAudio);
    activeConnection.off("audio_error", onConnectionAudioError);
  }
  const tracker = createVoiceCloseTracker(detach);
  const onConnectionClose = (info: MediaConnectionCloseInfo) => {
    const close: VoiceCloseInfo = {
      code: info.code,
      deliberate: info.deliberate,
      atMs: options.now(),
      ...(info.source === undefined ? {} : { source: info.source }),
      ...(info.reason === undefined ? {} : { reason: info.reason }),
      ...(info.wasClean === undefined ? {} : { wasClean: info.wasClean }),
    };
    // Once Discord has explicitly disconnected the streamer, a later transient close from the
    // other media transport must not erase that classification. A late deliberate close may,
    // however, replace the transient signal that started recovery.
    if (!tracker.record(close)) return;
    log.warn("Discord media connection closed", {
      guildId: options.input.guildId,
      channelId: options.input.channelId,
      ...(options.user === undefined ? {} : { user: options.user }),
      ...(close.source === undefined ? {} : { source: close.source }),
      code: close.code,
      ...(close.reason === undefined ? {} : { reason: close.reason }),
      ...(close.wasClean === undefined ? {} : { wasClean: close.wasClean }),
      deliberate: close.deliberate,
    });
    options.onClose?.(close);
  };
  const onConnectionAudio = (audio: ReceivedVoiceAudio) => {
    options.onAudio?.(audio);
  };
  activeConnection.on("close", onConnectionClose);
  activeConnection.on("audio", onConnectionAudio);
  activeConnection.on("audio_error", onConnectionAudioError);
  log.info("joined voice", {
    ...(options.user === undefined ? {} : { user: options.user }),
    guildId: options.input.guildId,
    channelId: options.input.channelId,
  });
  return tracker;
}
