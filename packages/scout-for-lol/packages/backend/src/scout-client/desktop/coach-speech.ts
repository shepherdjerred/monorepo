import type {
  VOICE_SPEECH_MODEL,
  VOICE_TRANSCRIPTION_MODEL,
} from "@shepherdjerred/voice-assistant/openai-audio.ts";
import type { ExploreRateLimitIdentity } from "#src/explore/rate-limit.ts";
import type { ExploreAudioReservation } from "#src/explore/spending/ledger.ts";
import {
  holdAudio as holdVoiceAudio,
  releaseAudio as releaseVoiceAudio,
  settleAudio as settleVoiceAudio,
  speakHeld as speakHeldVoice,
  type SpeechResult,
} from "#src/lib/voice-audio-spend.ts";

/**
 * The coach's audio spend and speech, shared by spoken turns
 * (`coach-voice-turn.ts`) and proactive answers spoken aloud
 * (`coach-trigger-speech-route.ts`).
 *
 * Spend holding, settlement, and release live in `#src/lib/voice-audio-spend.ts`
 * so Desktop Coach Voice and the Discord Voice Assistant enforce the same
 * monthly Explore spend allowance.
 */

export async function holdAudio(
  payer: ExploreRateLimitIdentity,
  model: typeof VOICE_TRANSCRIPTION_MODEL | typeof VOICE_SPEECH_MODEL,
  audioMs: number,
): Promise<ExploreAudioReservation | null> {
  return await holdVoiceAudio(payer, model, audioMs);
}

export async function settleAudio(
  reservation: ExploreAudioReservation,
  runId: string,
  audioMs: number,
): Promise<void> {
  await settleVoiceAudio(reservation, runId, audioMs);
}

export async function releaseAudio(
  reservation: ExploreAudioReservation,
): Promise<void> {
  await releaseVoiceAudio(reservation);
}

export async function speakHeld(
  input: Parameters<typeof speakHeldVoice>[0],
): Promise<SpeechResult> {
  return await speakHeldVoice(input);
}

/** Split PCM into ordered chunks of at most `maxChunkBytes`, base64-encoded. */
export function pcmChunks(pcm: Uint8Array, maxChunkBytes: number): string[] {
  const chunks: string[] = [];
  for (let offset = 0; offset < pcm.byteLength; offset += maxChunkBytes) {
    chunks.push(
      Buffer.from(pcm.subarray(offset, offset + maxChunkBytes)).toString(
        "base64",
      ),
    );
  }
  return chunks;
}
