export function buildRealtimeSessionConfig(options: {
  readonly assistantVoice: string;
  readonly transcriptionModel?: string;
}) {
  return {
    outputModalities: ["audio"] as const,
    parallelToolCalls: false,
    audio: {
      input: {
        format: { type: "audio/pcm" as const, rate: 24_000 },
        transcription: {
          model: options.transcriptionModel ?? "gpt-transcribe",
          language: "en",
        },
        turnDetection: null,
        noiseReduction: null,
      },
      output: {
        format: { type: "audio/pcm" as const, rate: 24_000 },
        voice: options.assistantVoice,
      },
    },
  };
}

export type VerifiedWakeTranscript = {
  readonly normalized: string;
  readonly command: string;
};

export function normalizeTranscript(transcript: string): string {
  return transcript
    .toLocaleLowerCase("en-US")
    .replaceAll(/[^a-z0-9\s]/g, " ")
    .replaceAll(/\s+/g, " ")
    .trim();
}

/**
 * Opt-in tolerance for the cloud transcript wake gate. The gate only ever runs after the local
 * phrase verifier accepted the audio, so its job is to confirm the transcript is addressed to the
 * bot — not to re-verify the acoustics. Transcription routinely garbles the bot's invented name
 * ("hey streamer", "a streamboat") and prepends a stray word ("uh hey streambot"), which the strict
 * prefix match rejects even though the speaker said the phrase.
 */
export type WakeTranscriptTolerance = {
  /** Words allowed before the greeting (transcribed filler or a clipped word). */
  readonly maxLeadingWords: number;
  /** Accepted transcriptions of each prefix's first word, in addition to the word itself. */
  readonly greetingVariants: readonly string[];
  /** Maximum edit distance between the transcribed name (one or two words, joined) and the
   * prefix's name with its spaces removed. */
  readonly maxNameEditDistance: number;
};

/** Levenshtein distance over the normalized `[a-z0-9 ]` alphabet, so code units are characters. */
function editDistance(left: string, right: string): number {
  let previous = Array.from({ length: right.length + 1 }, (_, index) => index);
  for (let leftIndex = 0; leftIndex < left.length; leftIndex += 1) {
    const current = [leftIndex + 1];
    for (let rightIndex = 0; rightIndex < right.length; rightIndex += 1) {
      const substitution = left[leftIndex] === right[rightIndex] ? 0 : 1;
      current.push(
        Math.min(
          (previous[rightIndex + 1] ?? 0) + 1,
          (current[rightIndex] ?? 0) + 1,
          (previous[rightIndex] ?? 0) + substitution,
        ),
      );
    }
    previous = current;
  }
  return previous[right.length] ?? 0;
}

/**
 * How many words after `start` read as the bot's name: the name may be transcribed as one word
 * or split in two ("stream by"), so take the span that reads closest to it, preferring the longer
 * span on a tie. Null when neither span is close enough.
 */
function nameSpan(
  words: readonly string[],
  start: number,
  name: string,
  maxDistance: number,
): number | null {
  let best: { span: number; distance: number } | null = null;
  for (const span of [1, 2]) {
    if (start + span > words.length) break;
    const heard = words.slice(start, start + span).join("");
    // A word as short as the full distance allows is a truncation, not the name: "stream"
    // alone is three edits from "streambot" and is ordinary speech.
    if (heard.length <= name.length - maxDistance) continue;
    const distance = editDistance(heard, name);
    if (distance > maxDistance) continue;
    if (best === null || distance <= best.distance) best = { span, distance };
  }
  return best?.span ?? null;
}

function verifyTolerantPrefix(
  normalized: string,
  words: readonly string[],
  prefix: string,
  tolerance: WakeTranscriptTolerance,
): VerifiedWakeTranscript | null {
  const [greeting, ...nameWords] = prefix.split(" ");
  const name = nameWords.join("");
  if (greeting === undefined || name.length === 0) return null;
  const greetings = new Set([greeting, ...tolerance.greetingVariants]);
  for (let lead = 0; lead <= tolerance.maxLeadingWords; lead += 1) {
    const word = words[lead];
    if (word === undefined || !greetings.has(word)) continue;
    const span = nameSpan(words, lead + 1, name, tolerance.maxNameEditDistance);
    if (span !== null) {
      return { normalized, command: words.slice(lead + 1 + span).join(" ") };
    }
  }
  return null;
}

function verifyTolerantWake(
  normalized: string,
  wakePrefixes: readonly string[],
  tolerance: WakeTranscriptTolerance,
): VerifiedWakeTranscript | null {
  const words = normalized.split(" ");
  for (const prefix of wakePrefixes) {
    const verified = verifyTolerantPrefix(normalized, words, prefix, tolerance);
    if (verified !== null) return verified;
  }
  return null;
}

/**
 * Final wake gate. Without `tolerance`, a configured phrase must be the leading normalized
 * words. With it, a near-miss transcription of the phrase also passes (see
 * {@link WakeTranscriptTolerance}); an exact leading match always wins.
 */
export function verifyWakeTranscript(
  transcript: string,
  wakePrefixes: readonly string[],
  tolerance?: WakeTranscriptTolerance,
): VerifiedWakeTranscript | null {
  const normalized = normalizeTranscript(transcript);
  for (const prefix of wakePrefixes) {
    if (normalized === prefix) return { normalized, command: "" };
    if (normalized.startsWith(`${prefix} `)) {
      return { normalized, command: normalized.slice(prefix.length + 1) };
    }
  }
  return tolerance === undefined
    ? null
    : verifyTolerantWake(normalized, wakePrefixes, tolerance);
}
