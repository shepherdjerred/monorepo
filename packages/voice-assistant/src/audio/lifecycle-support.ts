import type {
  KeywordDetectionEvidence,
  VoiceActivityDetector,
} from "@shepherdjerred/voice-assistant/local-models.ts";
import type { PendingVoiceTurn } from "./audio-lifecycle-types.ts";
import {
  VOICE_FRAGMENT_TAIL_MARGIN_MS,
  VOICE_VERIFICATION_DELAY_MS,
  VOICE_VERIFICATION_WINDOW_OFFSETS_MS,
} from "@shepherdjerred/voice-assistant/constants.ts";

const SAMPLE_RATE = 16_000;
const VAD_PRIME_SAMPLES = SAMPLE_RATE / 2;

/** Normalize an unknown thrown value to a readable message (never throws). */
export function getErrorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === "string") return error;
  try {
    return JSON.stringify(error);
  } catch {
    return String(error);
  }
}

export function defaultSilenceTicker(
  onTick: () => void,
  intervalMs: number,
): () => void {
  const timer = setInterval(onTick, intervalMs);
  return () => {
    clearInterval(timer);
  };
}

export function concatSamples(
  parts: readonly Float32Array[],
  length: number,
): Float32Array {
  const result = new Float32Array(length);
  let offset = 0;
  for (const part of parts) {
    result.set(part, offset);
    offset += part.length;
  }
  return result;
}

export function clearParts(parts: Float32Array[]): void {
  for (const part of parts) part.fill(0);
  parts.length = 0;
}

/**
 * Prime a candidate's VAD: a follow-up starts from the packet that opened it; a wake candidate
 * replays the last half second of pre-roll so speech already in progress counts.
 */
export function primeVad(
  vad: VoiceActivityDetector,
  pcm: readonly Float32Array[],
  sampleCount: number,
  followUp: boolean,
): void {
  if (followUp) {
    const candidateBoundary = pcm.at(-1);
    if (candidateBoundary !== undefined) vad.accept(candidateBoundary);
    return;
  }
  let skip = Math.max(0, sampleCount - VAD_PRIME_SAMPLES);
  for (const part of pcm) {
    // Walk from the beginning without copying or changing the retained verifier audio.
    const offset = Math.min(skip, part.length);
    skip -= offset;
    if (offset < part.length) vad.accept(part.subarray(offset));
  }
}

/** The endpoint evidence a pending turn reports when it ends. */
export function endpointEvidence(
  pending: PendingVoiceTurn,
  reason: string,
  pcm16k: Float32Array,
) {
  return {
    reason,
    sampleCount: pending.sampleCount,
    dtxSamples: pending.dtxSamples,
    sawSpeech: pending.sawSpeech,
    pcm16k,
  };
}

/** The progress counters every new pending turn starts from. */
export function initialPendingProgress(
  windowEnds: readonly number[],
): Pick<
  PendingVoiceTurn,
  | "dtxSamples"
  | "postCandidateSamples"
  | "verificationWindowEnds"
  | "nextVerificationWindow"
  | "bestRejectedScore"
  | "firstVerificationStartedAtMs"
  | "verificationStartedAtSamples"
  | "postVerificationSamples"
  | "vadCompleted"
  | "verificationRunning"
  | "inputEnded"
> {
  return {
    dtxSamples: 0,
    postCandidateSamples: 0,
    verificationWindowEnds: windowEnds,
    nextVerificationWindow: 0,
    bestRejectedScore: null,
    firstVerificationStartedAtMs: null,
    verificationStartedAtSamples: 0,
    postVerificationSamples: 0,
    vadCompleted: false,
    verificationRunning: false,
    inputEnded: false,
  };
}

/**
 * Where the phrase-verifier windows end, in absolute samples into a candidate's pending audio
 * (which starts with the speaker's held pre-roll).
 *
 * Anchored to the fragment's own timestamp rather than to sherpa's emission: the decoder reports
 * a match roughly 350-550 ms after the audio it matched, by a margin that varies more than the
 * verifier's whole tolerance. Each fragment also ends at a different point in the phrase, so the
 * remaining tail is per-fragment. The emission lag routinely exceeds the short tails, so the
 * anchor usually lies inside audio already held; windows are cut there rather than at the latest
 * sample, which would score a window shifted past the end-aligned phrase the verifier was
 * trained on. A runtime that reports no timestamp falls back to a single window after the fixed
 * delay, which is set to the measured zero-false-accept point.
 */
export function verificationWindowEnds(input: {
  /** Pre-roll samples held when the candidate fired. */
  readonly heldSamples: number;
  /** Samples fed to the keyword stream since its last reset (sherpa timestamps are relative). */
  readonly keywordStreamSamples: number;
  readonly match: KeywordDetectionEvidence;
  readonly fragmentTailMs: Readonly<Record<string, number>>;
  readonly verificationDelayMs: number | undefined;
  readonly offsetsMs: readonly number[] | undefined;
}): number[] {
  const { heldSamples, match } = input;
  if (match.fragmentEndSeconds === null) {
    const delayMs = input.verificationDelayMs ?? VOICE_VERIFICATION_DELAY_MS;
    return [heldSamples + Math.ceil((delayMs / 1000) * SAMPLE_RATE)];
  }
  const tailMs = input.fragmentTailMs[match.phrase];
  if (tailMs === undefined) {
    // The keyword file and the tail table are one contract; a fragment in one and not the other
    // is a packaging bug, not a runtime condition to paper over.
    throw new Error(
      `No verification tail is defined for fragment ${match.phrase}`,
    );
  }
  const fragmentEndSamples = Math.round(match.fragmentEndSeconds * SAMPLE_RATE);
  // The held pre-roll is the newest `heldSamples` of the keyword stream, so the fragment's end
  // sits this far before the end of the held audio.
  const fragmentEndInHeld =
    heldSamples - (input.keywordStreamSamples - fragmentEndSamples);
  const anchor =
    fragmentEndInHeld +
    Math.ceil(((tailMs + VOICE_FRAGMENT_TAIL_MARGIN_MS) / 1000) * SAMPLE_RATE);
  const ends = new Set<number>();
  for (const offsetMs of input.offsetsMs ??
    VOICE_VERIFICATION_WINDOW_OFFSETS_MS) {
    // A window cannot end before any audio exists; such an offset collapses onto the first
    // sample rather than scoring an all-silent window.
    ends.add(Math.max(1, anchor + Math.round((offsetMs / 1000) * SAMPLE_RATE)));
  }
  return [...ends].toSorted((left, right) => left - right);
}
