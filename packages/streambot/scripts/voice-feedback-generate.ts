/**
 * Regenerate committed spoken-feedback clips using the same OpenAI voice as the assistant.
 * Requires LLM_GATEWAY_URL and LLM_GATEWAY_API_KEY. The WAVs are committed assets, not build outputs.
 *
 *   bun run scripts/voice-feedback-generate.ts [--phrase hey-streambot|hey-scout]
 *
 */
import path from "node:path";
import {
  synthesizeVoiceAnswer,
  VOICE_SPEECH_SAMPLE_RATE,
} from "@shepherdjerred/voice-assistant/openai-audio.ts";
import { encodePcm16MonoWaveBytes } from "@shepherdjerred/voice-assistant/audio/wave-io.ts";
import {
  parsePhraseCliArgs,
  resolveVoiceWakePhrase,
} from "@shepherdjerred/streambot/voice/corpus-phrases.ts";
import {
  requireVoiceOpenAiAccessFromEnv,
  voiceAudioEndpoint,
} from "@shepherdjerred/streambot/voice/openai-access.ts";

type FeedbackLine = { readonly file: string; readonly text: string };

const FEEDBACK_LINES: Record<
  "hey-streambot" | "hey-scout",
  readonly FeedbackLine[]
> = {
  "hey-streambot": [
    {
      file: "feedback-retry.wav",
      text: "Sorry, I didn't catch that. Say Hey Streambot and try again.",
    },
    { file: "feedback-prompt.wav", text: "What would you like me to play?" },
  ],
  "hey-scout": [
    {
      file: "feedback-retry.wav",
      text: "Sorry, I didn't catch that. Say Hey Scout and try again.",
    },
    { file: "feedback-prompt.wav", text: "What would you like to know?" },
  ],
};

const DESTINATIONS: Record<"hey-streambot" | "hey-scout", string> = {
  "hey-streambot": path.join(import.meta.dir, "..", "assets", "voice"),
  "hey-scout": path.join(
    import.meta.dir,
    "../../scout-for-lol/packages/backend/assets/voice",
  ),
};

const values = parsePhraseCliArgs(
  `Regenerate committed spoken-feedback clips for a wake phrase.

Usage:
  bun run scripts/voice-feedback-generate.ts [--phrase hey-streambot|hey-scout]
`,
);

const phrase = resolveVoiceWakePhrase(values.phrase);
const lines = FEEDBACK_LINES[phrase.slug];
const assetsDir = DESTINATIONS[phrase.slug];
const endpoint = voiceAudioEndpoint(requireVoiceOpenAiAccessFromEnv());

for (const line of lines) {
  const pcm = await synthesizeVoiceAnswer({
    ...endpoint,
    text: line.text,
    signal: AbortSignal.timeout(60_000),
  });
  await Bun.write(
    path.join(assetsDir, line.file),
    encodePcm16MonoWaveBytes(pcm, VOICE_SPEECH_SAMPLE_RATE),
  );
  console.log(`wrote ${path.join(assetsDir, line.file)}`);
}
