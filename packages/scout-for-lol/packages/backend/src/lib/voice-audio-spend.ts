import * as Sentry from "@sentry/bun";
import { isQuotaExhaustedError } from "@shepherdjerred/voice-assistant";
import {
  VOICE_SPEECH_MODEL,
  VOICE_SPEECH_SAMPLE_RATE,
  VOICE_TRANSCRIPTION_MODEL,
  synthesizeVoiceAnswer,
  transcribeVoiceQuestion,
} from "@shepherdjerred/voice-assistant/openai-audio.ts";
import { exploreSpendPolicy } from "#src/config/dynamic.ts";
import type { ExploreRateLimitIdentity } from "#src/explore/rate-limit.ts";
import {
  ExploreBudgetError,
  releaseExploreAudio,
  reserveExploreAudio,
  settleExploreAudio,
  type ExploreAudioReservation,
} from "#src/explore/spending/ledger.ts";
import { createLogger } from "#src/logger.ts";
import { voiceAudioRequestSignal } from "#src/voice-assistant/constants.ts";

/**
 * Shared spend-guarded STT and TTS helpers for Desktop Coach Voice and the
 * Discord Voice Assistant.
 *
 * Every provider call is held against the speaker's monthly Explore spend
 * allowance before the provider is called, settled at the audio's actual
 * length when it completes, and released when it does not.
 */

const logger = createLogger("voice-audio-spend");

/**
 * What the speech-to-text and text-to-speech calls authenticate with and where
 * they go. Through the gateway, `baseUrl` is its OpenAI route and `headers`
 * tags the traffic `<caller>-voice`, so voice spend stays attributable apart
 * from text inference on the same virtual key.
 */
export type VoiceCredential = {
  readonly apiKey: string;
  readonly baseUrl?: string | undefined;
  readonly headers?: Readonly<Record<string, string>> | undefined;
};

/** `synthesizeVoiceAnswer`'s PCM: 16-bit mono. */
export const SPEECH_BYTES_PER_MS = (VOICE_SPEECH_SAMPLE_RATE * 2) / 1000;

/**
 * The longest a spoken answer can take to say, per character: a deliberately
 * slow 10 characters a second, so the hold taken before synthesis, when the
 * audio's length is unknown, covers what the provider can bill.
 */
export const SPEECH_MS_PER_CHARACTER = 100;

/** `transcribeVoiceQuestion` takes 16 kHz mono float samples. */
export const TRANSCRIPTION_SAMPLE_RATE_HZ = 16_000;

/** Duration of a 16 kHz mono sample buffer, in milliseconds. */
export function pcm16kDurationMs(pcm16k: Float32Array): number {
  return Math.round((pcm16k.length / TRANSCRIPTION_SAMPLE_RATE_HZ) * 1000);
}

/**
 * Hold the allowance for `audioMs` of audio before a provider is called.
 * Null when the owner's or Explore's monthly allowance cannot cover it; any
 * other ledger failure is a broken contract and propagates.
 */
export async function holdAudio(
  payer: ExploreRateLimitIdentity,
  model: typeof VOICE_TRANSCRIPTION_MODEL | typeof VOICE_SPEECH_MODEL,
  audioMs: number,
): Promise<ExploreAudioReservation | null> {
  try {
    return await reserveExploreAudio({
      ownerId: payer.userId,
      pool: payer.pool,
      runId: globalThis.crypto.randomUUID(),
      model,
      audioMs,
      policy: exploreSpendPolicy(payer.pool),
    });
  } catch (error) {
    if (error instanceof ExploreBudgetError) return null;
    throw error;
  }
}

/** Settle a hold at the audio's real length; a ledger failure is reported, never the turn's end. */
export async function settleAudio(
  reservation: ExploreAudioReservation,
  runId: string,
  audioMs: number,
): Promise<void> {
  try {
    await settleExploreAudio(reservation, { audioMs, runId });
  } catch (error) {
    logger.error("Voice audio spend was not recorded", {
      runId,
      model: reservation.model,
      error: error instanceof Error ? error.message : String(error),
    });
    Sentry.captureException(error, { tags: { source: "voice-audio-spend" } });
  }
}

/** Give back a hold whose provider call did not complete. */
export async function releaseAudio(
  reservation: ExploreAudioReservation,
): Promise<void> {
  try {
    await releaseExploreAudio(reservation);
  } catch (error) {
    logger.error("Voice audio hold was not released", {
      model: reservation.model,
      error: error instanceof Error ? error.message : String(error),
    });
    Sentry.captureException(error, { tags: { source: "voice-audio-spend" } });
  }
}

export type AudioFailureReason = "budget" | "failed" | "aborted";
export type AudioFailureSource = "ledger" | "provider";
export type VoiceAudioFailure = {
  readonly reason: AudioFailureReason;
  readonly source: AudioFailureSource;
  readonly error?: unknown;
};

export type SpeechResult =
  | { readonly ok: true; readonly pcm: Uint8Array }
  | ({ readonly ok: false } & VoiceAudioFailure);

export type TranscribeHeldResult =
  | {
      readonly ok: true;
      readonly transcript: string;
      /**
       * Settle a deferred hold against `runId` (or a standalone UUID when no
       * Explore run follows). Idempotent; a no-op unless `deferSettle` was true.
       */
      readonly settle: (runId?: string) => Promise<void>;
    }
  | ({ readonly ok: false } & VoiceAudioFailure);

/**
 * Transcribe `pcm16k` with a spend hold taken before the provider is called.
 * By default the hold is settled immediately upon completion; pass
 * `deferSettle: true` when the caller will attach the spend to a run id minted
 * after transcript verification (and must call `result.settle(...)`).
 */
export async function transcribeHeld(input: {
  /** Whose allowance the audio spends. */
  readonly payer: ExploreRateLimitIdentity;
  readonly credential: VoiceCredential;
  readonly pcm16k: Float32Array;
  readonly durationMs?: number | undefined;
  readonly runId?: string | undefined;
  readonly deferSettle?: boolean | undefined;
  readonly signal: AbortSignal;
  readonly timeoutMs?: number | undefined;
  readonly transcribe?: typeof transcribeVoiceQuestion | undefined;
}): Promise<TranscribeHeldResult> {
  const durationMs = input.durationMs ?? pcm16kDurationMs(input.pcm16k);
  const hold = await holdAudio(
    input.payer,
    VOICE_TRANSCRIPTION_MODEL,
    durationMs,
  );
  if (hold === null) {
    return { ok: false, reason: "budget", source: "ledger" };
  }
  let transcript: string;
  try {
    transcript = await (input.transcribe ?? transcribeVoiceQuestion)({
      ...input.credential,
      pcm16k: input.pcm16k,
      signal: voiceAudioRequestSignal(input.signal, input.timeoutMs),
    });
  } catch (error) {
    await releaseAudio(hold);
    if (input.signal.aborted) {
      return { ok: false, reason: "aborted", source: "provider", error };
    }
    const budget = isQuotaExhaustedError(error);
    logger.warn("Voice transcription failed", {
      ownerId: input.payer.userId,
      budget,
      error: error instanceof Error ? error.message : String(error),
    });
    return {
      ok: false,
      reason: budget ? "budget" : "failed",
      source: "provider",
      error,
    };
  }
  let settled = false;
  const settle = async (
    runId: string = globalThis.crypto.randomUUID(),
  ): Promise<void> => {
    if (settled) return;
    settled = true;
    await settleAudio(hold, runId, durationMs);
  };
  if (input.deferSettle !== true) {
    await settle(input.runId);
  }
  return { ok: true, transcript, settle };
}

/**
 * Speak `text` for the answer of `runId`: hold the allowance for the longest
 * it can take, synthesize, then settle the hold at the speech's real length.
 */
export async function speakHeld(input: {
  /** Whose allowance the audio spends. */
  readonly payer: ExploreRateLimitIdentity;
  readonly credential: VoiceCredential;
  readonly runId?: string | undefined;
  readonly text: string;
  readonly signal: AbortSignal;
  readonly timeoutMs?: number | undefined;
  readonly synthesize?: typeof synthesizeVoiceAnswer | undefined;
}): Promise<SpeechResult> {
  const hold = await holdAudio(
    input.payer,
    VOICE_SPEECH_MODEL,
    input.text.length * SPEECH_MS_PER_CHARACTER,
  );
  if (hold === null) {
    return { ok: false, reason: "budget", source: "ledger" };
  }
  let pcm: Uint8Array;
  try {
    pcm = await (input.synthesize ?? synthesizeVoiceAnswer)({
      ...input.credential,
      text: input.text,
      signal: voiceAudioRequestSignal(input.signal, input.timeoutMs),
    });
  } catch (error) {
    await releaseAudio(hold);
    if (input.signal.aborted) {
      return { ok: false, reason: "aborted", source: "provider", error };
    }
    const budget = isQuotaExhaustedError(error);
    logger.warn("Voice speech failed", {
      runId: input.runId,
      budget,
      error: error instanceof Error ? error.message : String(error),
    });
    return {
      ok: false,
      reason: budget ? "budget" : "failed",
      source: "provider",
      error,
    };
  }
  await settleAudio(
    hold,
    input.runId ?? globalThis.crypto.randomUUID(),
    pcm.byteLength / SPEECH_BYTES_PER_MS,
  );
  return { ok: true, pcm };
}
