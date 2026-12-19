/**
 * Offline first-party procedural harmonic synthesis for Facet sensory feedback.
 * Pure deterministic additive bell & chime synthesis at 48 kHz mono PCM16.
 * Zero third-party recordings, zero broadband noise hiss.
 */
export const sampleRate = 48_000;
export const cueNames = ["create", "complete", "delete", "reverse"] as const;
export type CueName = (typeof cueNames)[number];

type HarmonicPartial = {
  /** Frequency ratio relative to the note fundamental (e.g. 1, 2, 3). */
  readonly ratio: number;
  /** Relative linear amplitude weight. */
  readonly amplitude: number;
  /** Exponential decay multiplier relative to the note base decay tau. */
  readonly decayRate: number;
};

type Note = {
  /** Onset offset in milliseconds. */
  readonly startMs: number;
  /** Note window length in milliseconds. */
  readonly lengthMs: number;
  /** Starting fundamental frequency in Hz. */
  readonly startHz: number;
  /** Target fundamental frequency in Hz (equal to startHz for pure chimes). */
  readonly endHz: number;
  /** Glide duration in milliseconds (0 for constant pitch). */
  readonly glideMs: number;
  /** Smooth raised-cosine attack time in milliseconds. */
  readonly attackMs: number;
  /** Exponential decay time constant (tau) in milliseconds. */
  readonly decayTauMs: number;
  /** Smooth raised-cosine release fade at the end of the note window. */
  readonly releaseMs: number;
  /** Relative note gain. */
  readonly weight: number;
  /** Additive harmonic partials. */
  readonly partials: readonly HarmonicPartial[];
};

type Voice = {
  readonly milliseconds: number;
  /** Target peak PCM16 amplitude (full scale = 32768). */
  readonly peak: number;
  readonly notes: readonly Note[];
};

const glassyBellPartials: readonly HarmonicPartial[] = [
  { ratio: 1, amplitude: 1, decayRate: 1 },
  { ratio: 2, amplitude: 0.24, decayRate: 1.85 },
  { ratio: 3, amplitude: 0.075, decayRate: 2.8 },
];

const crispPopPartials: readonly HarmonicPartial[] = [
  { ratio: 1, amplitude: 1, decayRate: 1 },
  { ratio: 2, amplitude: 0.18, decayRate: 2.1 },
  { ratio: 3, amplitude: 0.04, decayRate: 3.2 },
];

const warmTapPartials: readonly HarmonicPartial[] = [
  { ratio: 1, amplitude: 1, decayRate: 1 },
  { ratio: 2, amplitude: 0.14, decayRate: 2.4 },
];

const voices: Record<CueName, Voice> = {
  // Crisp, gentle ascending pop (D5 587.33 Hz -> A5 880 Hz), peak -8.0 dBFS.
  create: {
    milliseconds: 110,
    peak: 13_045,
    notes: [
      {
        startMs: 0,
        lengthMs: 110,
        startHz: 587.33,
        endHz: 880,
        glideMs: 28,
        attackMs: 2.5,
        decayTauMs: 21,
        releaseMs: 14,
        weight: 1,
        partials: crispPopPartials,
      },
    ],
  },
  // Bright, glassy, rewarding Todoist-like ascending chime (C6 1046.5 Hz -> G6 1568 Hz),
  // peak -6.5 dBFS, 176 ms total duration (two distinct overlapping harmonic bell notes).
  complete: {
    milliseconds: 176,
    peak: 15_505,
    notes: [
      {
        startMs: 0,
        lengthMs: 74,
        startHz: 1046.5,
        endHz: 1046.5,
        glideMs: 0,
        attackMs: 2.5,
        decayTauMs: 14,
        releaseMs: 14,
        weight: 0.88,
        partials: glassyBellPartials,
      },
      {
        startMs: 62,
        lengthMs: 114,
        startHz: 1568,
        endHz: 1568,
        glideMs: 0,
        attackMs: 3,
        decayTauMs: 27,
        releaseMs: 16,
        weight: 1,
        partials: glassyBellPartials,
      },
    ],
  },
  // Subtle muted warm tap (E4 329.63 Hz -> B3 246.94 Hz), peak -10.0 dBFS.
  delete: {
    milliseconds: 110,
    peak: 10_362,
    notes: [
      {
        startMs: 0,
        lengthMs: 110,
        startHz: 329.63,
        endHz: 246.94,
        glideMs: 42,
        attackMs: 3,
        decayTauMs: 21,
        releaseMs: 14,
        weight: 1,
        partials: warmTapPartials,
      },
    ],
  },
  // Crisp light descending rewind pair (D6 1174.66 Hz -> A5 880 Hz), peak -8.5 dBFS.
  reverse: {
    milliseconds: 110,
    peak: 12_316,
    notes: [
      {
        startMs: 0,
        lengthMs: 56,
        startHz: 1174.66,
        endHz: 1174.66,
        glideMs: 0,
        attackMs: 2.5,
        decayTauMs: 14,
        releaseMs: 12,
        weight: 1,
        partials: glassyBellPartials,
      },
      {
        startMs: 28,
        lengthMs: 82,
        startHz: 880,
        endHz: 880,
        glideMs: 0,
        attackMs: 2.5,
        decayTauMs: 15,
        releaseMs: 14,
        weight: 0.56,
        partials: glassyBellPartials,
      },
    ],
  },
};

function sampleAt(samples: Float64Array, index: number): number {
  const value = samples[index];
  if (value === undefined) {
    throw new RangeError(`Sample index ${index.toString()} is out of range.`);
  }
  return value;
}

function addNote(samples: Float64Array, note: Note): void {
  const startSample = Math.round((note.startMs * sampleRate) / 1000);
  const lengthSamples = Math.round((note.lengthMs * sampleRate) / 1000);
  const attackSamples = Math.max(
    1,
    Math.round((note.attackMs * sampleRate) / 1000),
  );
  const releaseSamples = Math.max(
    1,
    Math.round((note.releaseMs * sampleRate) / 1000),
  );
  const glideSamples = Math.round((note.glideMs * sampleRate) / 1000);
  const tauSamples = (note.decayTauMs * sampleRate) / 1000;
  const twoPi = Math.PI * 2;
  const phases = new Float64Array(note.partials.length);

  for (let index = 0; index < lengthSamples; index += 1) {
    let hz = note.endHz;
    if (glideSamples > 0 && index < glideSamples) {
      // Smooth raised-cosine pitch transition avoids spectral clicks.
      const progress = 0.5 - 0.5 * Math.cos((Math.PI * index) / glideSamples);
      hz = note.startHz + (note.endHz - note.startHz) * progress;
    }

    const attackEnv =
      index < attackSamples
        ? 0.5 - 0.5 * Math.cos((Math.PI * index) / attackSamples)
        : 1;

    const remaining = lengthSamples - 1 - index;
    const releaseEnv =
      remaining < releaseSamples
        ? 0.5 - 0.5 * Math.cos((Math.PI * remaining) / releaseSamples)
        : 1;

    let sample = 0;
    for (const [p, partial] of note.partials.entries()) {
      const phase = sampleAt(phases, p);
      const partialDecay = Math.exp((-index * partial.decayRate) / tauSamples);
      sample += Math.sin(phase) * partial.amplitude * partialDecay;
      phases[p] = (phase + (twoPi * hz * partial.ratio) / sampleRate) % twoPi;
    }

    const position = startSample + index;
    if (position < samples.length) {
      samples[position] =
        sampleAt(samples, position) +
        sample * attackEnv * releaseEnv * note.weight;
    }
  }
}

function monoPcm16Wave(pcm: Uint8Array): Uint8Array {
  const format = new Uint8Array(16);
  const fields = new DataView(format.buffer);
  fields.setUint16(0, 1, true); // PCM
  fields.setUint16(2, 1, true); // mono
  fields.setUint32(4, sampleRate, true);
  fields.setUint32(8, sampleRate * 2, true);
  fields.setUint16(12, 2, true); // bytes per frame
  fields.setUint16(14, 16, true); // bits per sample
  // Both owned payloads have even lengths, so neither RIFF chunk needs padding.
  const chunks = [
    { id: "fmt ", payload: format },
    { id: "data", payload: pcm },
  ];
  const bytes = new Uint8Array(
    12 + chunks.reduce((length, chunk) => length + 8 + chunk.payload.length, 0),
  );
  const view = new DataView(bytes.buffer);
  const text = new TextEncoder();
  bytes.set(text.encode("RIFF"));
  view.setUint32(4, bytes.length - 8, true);
  bytes.set(text.encode("WAVE"), 8);
  let offset = 12;
  for (const chunk of chunks) {
    bytes.set(text.encode(chunk.id), offset);
    view.setUint32(offset + 4, chunk.payload.length, true);
    bytes.set(chunk.payload, offset + 8);
    offset += 8 + chunk.payload.length;
  }
  return bytes;
}

export function synthesizeCue(name: CueName): Uint8Array {
  const voice = voices[name];
  const sampleCount = Math.round((voice.milliseconds * sampleRate) / 1000);
  const samples = new Float64Array(sampleCount);
  for (const note of voice.notes) {
    addNote(samples, note);
  }

  let maximum = 0;
  for (const sample of samples) {
    const magnitude = Math.abs(sample);
    if (magnitude > maximum) {
      maximum = magnitude;
    }
  }
  if (maximum === 0) {
    throw new Error(`Synthesized cue '${name}' produced silence.`);
  }

  const pcm = new Uint8Array(samples.length * 2);
  const view = new DataView(pcm.buffer);
  for (const [i, sample] of samples.entries()) {
    const quantized = Math.round((sample * voice.peak) / maximum);
    view.setInt16(i * 2, Math.max(-32_768, Math.min(32_767, quantized)), true);
  }
  return monoPcm16Wave(pcm);
}
