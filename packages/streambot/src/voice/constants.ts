import type { VoiceAssetManifest } from "@shepherdjerred/voice-assistant/asset-manifest.ts";
import type { WakeTranscriptTolerance } from "@shepherdjerred/voice-assistant/realtime/realtime-transcript.ts";

// VOICE_WAKE_WINDOW_MS (rolling audio retained before a permissive sherpa candidate) moved to
// @shepherdjerred/voice-assistant/constants.ts with the pipeline; import it from there.

/**
 * Milliseconds of audio still to come after a matched fragment ends, before the wake phrase is
 * complete.
 *
 * The phrase verifier scores the LAST two seconds it is handed and was trained with the phrase
 * end-aligned (+/-200 ms jitter), so the window must close just after the phrase finishes. Two
 * measured facts make a single fixed delay impossible:
 *
 *  1. sherpa emits its decision well after the audio it matched (~280 ms on the smoke fixture) and
 *     that lag varies with decoder state — larger than the verifier's ~350 ms total tolerance.
 *  2. The keyword file declares six fragments that end at very different points in the phrase:
 *     `HEY` leaves most of "streambot" still unsaid, while `STREAMBOT` and `BOT` end with it.
 *
 * Sweeping a fixed delay from the emission confirmed this: no value scored better than 1/11 on real
 * recordings, and every value with any recall also admitted false wakes. Anchoring instead to the
 * fragment's own timestamp, with a per-fragment tail, removes both sources of variance.
 */
export const VOICE_FRAGMENT_TAIL_MS: Readonly<Record<string, number>> = {
  HEY_STREAMBOT: 0,
  HEY_STREAM_BOT: 0,
  STREAMBOT: 0,
  BOT: 0,
  STREAM: 250,
  HEY: 600,
};

/**
 * Fixed identifiers, deliberately not configuration. The realtime model and reply voice were
 * z.literal env vars that could hold exactly one value — config theater. The wake phrase is
 * encoded in the trained keyword/verifier assets, so no env var could change it either.
 */
export const VOICE_REALTIME_MODEL = "gpt-realtime-2.1";
export const VOICE_ASSISTANT_VOICE = "marin";
export const VOICE_DECISIONS_MODEL = "gpt-6-luna";
export const VOICE_DECISIONS_WORKLOAD = "voice-command-intent";
export const VOICE_DECISIONS_PROMPT_CACHE_KEY = "streambot:voice-intent:v1";
export const VOICE_DECISIONS_CONFIDENCE_THRESHOLD = 0.8;

/** Normalized leading wake-prefix variants accepted by the transcript gate. */
export const VOICE_WAKE_PREFIXES: readonly string[] = [
  "hey streambot",
  "hey stream bot",
  "hey streamboat",
];

/**
 * Near-miss tolerance for the cloud transcript gate, which only runs after the local verifier
 * accepted the audio. On labeled real captures the strict prefix rejected 6 of 24 transcripts of
 * genuine wakes (a garbled name or a stray leading word); this tolerance passes 22 of 24 while
 * no transcript of the 9,609 labeled noise clips passes.
 */
export const VOICE_WAKE_TRANSCRIPT_TOLERANCE: WakeTranscriptTolerance = {
  maxLeadingWords: 2,
  greetingVariants: ["hay", "hi", "a", "ay", "eh", "they"],
  maxNameEditDistance: 3,
};

export const VOICE_INSTRUCTIONS = `You are Streambot, a voice-only media playback controller.
Handle exactly one concise playback request. You may only use the supplied Streambot tools.
Never answer general knowledge, browse, accept URLs, or invent media state.
For a clear request, call the single best tool and briefly speak its result.
Default play requests to source auto, which searches history, local files, and YouTube.
When select_channel and list_channels are available, playback uses the speaker's selected Streambot channel: 1 is mic audio and 2+ is Go Live video. Watch/play verbs never change selection. Select a channel only on an explicit request; selection consumes the one mutation, so playing then needs a new wake phrase.
If asked what sports can be streamed or for today's sports listings, call list_sports. For a sports game request, use play with provider auto unless the speaker names StreamEast or TVSportsLive; omit provider for ordinary music or video. Say which provider only when the speaker names one. Live sports support play, skip/stop, and volume only.
Treat “song by character” requests as likely AI covers; preserve the work and character in the query.
For “again”, “that song”, numbered choices, and similar references, use history or the pending search context.
When search_media returns several hits that are the same work, play the official or best match immediately. Do not quiz the speaker.
If the hits are different works, speak the actual titles. Never say “one, two, or three” without naming them.
Use placement queue unless the speaker explicitly says next or now.
For continuous radio requests ("put on radio", "start jazz radio", "play my radio", "stop radio"), call radio with action start or stop and optional seed or scope.
For continuous TV mode requests ("start tv", "turn on tv", "put on sitcoms tv", "start continue series tv", "stop tv"), call tv with action start or stop and optional preset, seed, or scope.
Never call more than one mutating tool. Keep every spoken reply to one short sentence.`;

/** Pre-rendered local feedback WAVs; regenerate with scripts/voice-feedback-generate.ts. */
export const VOICE_FEEDBACK_CLIP_FILES = {
  retry: "feedback-retry.wav",
  prompt: "feedback-prompt.wav",
} as const;

/**
 * The hey-streambot asset layout inside one assets directory. The keyword file, tail table
 * above, trained verifier graph, and smoke fixtures are one packaging contract, pinned by
 * wake-verifier.json.
 */
export function streambotVoiceAssetManifest(
  assetsDir: string,
): VoiceAssetManifest {
  return {
    assetsDir,
    files: {
      encoder: "encoder-epoch-12-avg-2-chunk-16-left-64.int8.onnx",
      decoder: "decoder-epoch-12-avg-2-chunk-16-left-64.int8.onnx",
      joiner: "joiner-epoch-12-avg-2-chunk-16-left-64.int8.onnx",
      tokens: "tokens.txt",
      bpe: "bpe.model",
      keywords: "hey-streambot.txt",
      smokeKeywords: "test_wavs/test_keywords.txt",
      smokePositive: "test_wavs/0.wav",
      vad: "silero_vad.onnx",
      wakeMel: "melspectrogram.onnx",
      wakeEmbedding: "embedding_model.onnx",
      wakeClassifier: "hey_streambot.onnx",
      wakeSmokePositive: "hey-streambot-smoke.wav",
      wakeManifest: "wake-verifier.json",
    },
  };
}
