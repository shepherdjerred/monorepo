import { describe, expect, test } from "vitest";
import {
  createNoopVoiceMetrics,
  NOOP_VOICE_LOGGER,
  VoiceAudioLifecycle,
  type LocalVoiceModels,
  type LocalWakeVerificationEvidence,
} from "@shepherdjerred/voice-assistant";
import { createMarkerLocalVoiceModels } from "@shepherdjerred/voice-assistant/testing.ts";

// Every packet decodes to 100 ms of audio filled with its 1-based packet number, so the last
// sample a verifier window contains names the packet the window ended in.
const PACKET_SAMPLES = 1600;

type Harness = {
  readonly lifecycle: VoiceAudioLifecycle;
  readonly windows: Float32Array[];
  readonly decisions: LocalWakeVerificationEvidence[];
  readonly endpoints: string[];
  readonly wakes: { count: number };
  readonly feed: (packets: number) => Promise<void>;
};

function harness(options: {
  readonly fragment: string;
  readonly fragmentEndSeconds: number;
  readonly firesOnPacket: number;
  readonly scores: readonly number[];
  readonly offsetsMs?: readonly number[];
}): Harness {
  const windows: Float32Array[] = [];
  const decisions: LocalWakeVerificationEvidence[] = [];
  const endpoints: string[] = [];
  const wakes = { count: 0 };
  const base = createMarkerLocalVoiceModels({ wakeOn: -1 });
  const models: LocalVoiceModels = {
    ...base,
    createKeywordDetector: () => ({
      accept: (samples) =>
        samples[0] === options.firesOnPacket
          ? {
              detector: "sherpa",
              phrase: options.fragment,
              score: null,
              fragmentEndSeconds: options.fragmentEndSeconds,
            }
          : null,
      reset: () => {
        /* fake keeps no stream state */
      },
      close: () => {
        /* fake has no native handle */
      },
    }),
    verifyWakePhrase: (samples) => {
      windows.push(Float32Array.from(samples));
      const score = options.scores[windows.length - 1] ?? 0;
      return Promise.resolve({ accepted: score >= 0.6, score });
    },
  };
  const lifecycle = new VoiceAudioLifecycle({
    fragmentTailMs: { HEY: 600, BOT: 0 },
    metrics: createNoopVoiceMetrics().lifecycle,
    observability: { logger: NOOP_VOICE_LOGGER, stagePrefix: "test.voice" },
    models,
    preRollMs: 2000,
    maxUtteranceMs: 15_000,
    postVerificationMs: 0,
    ...(options.offsetsMs === undefined
      ? {}
      : { verificationWindowOffsetsMs: options.offsetsMs }),
    createSilenceTicker: () => () => null,
    createDecoder: () => ({
      decode: (opus) => new Float32Array(PACKET_SAMPLES).fill(opus[0] ?? 0),
      close: () => {
        /* fake has no decoder handle */
      },
    }),
    onLocalVerification: (evidence) => decisions.push(evidence),
    onEndpoint: ({ reason }) => endpoints.push(reason),
    onWake: () => {
      wakes.count += 1;
    },
    onTurn: () => Promise.resolve(),
  });
  let next = 1;
  return {
    lifecycle,
    windows,
    decisions,
    endpoints,
    wakes,
    feed: async (packets) => {
      for (let index = 0; index < packets; index += 1) {
        lifecycle.accept({ userId: "speaker-a", opus: new Uint8Array([next]) });
        next += 1;
        await Bun.sleep(0);
      }
    },
  };
}

function lastPacketIn(window: Float32Array | undefined): number | undefined {
  return window?.at(-1);
}

describe("VoiceAudioLifecycle phrase-verifier alignment", () => {
  test("cuts the window at the anchored phrase end when sherpa emits after it", async () => {
    // sherpa reports BOT after 1.0 s of stream audio, but the fragment ended at 0.5 s: the
    // anchor (0.5 s + 0 ms tail + 150 ms margin = 10,400 samples) is already held.
    const run = harness({
      fragment: "BOT",
      fragmentEndSeconds: 0.5,
      firesOnPacket: 10,
      scores: [0.9],
    });
    await run.feed(10);

    expect(run.windows).toHaveLength(1);
    expect(run.windows[0]?.length).toBe(10_400);
    // Sample 10,399 lies in packet 7 — not packet 10, where the late emission arrived.
    expect(lastPacketIn(run.windows[0])).toBe(7);
    expect(run.decisions).toEqual([
      expect.objectContaining({ accepted: true, score: 0.9, fragment: "BOT" }),
    ]);
    run.lifecycle.close();
  });

  test("waits for audio when the anchored phrase end is still to come", async () => {
    // HEY ended at 0.95 s; its 600 ms tail + 150 ms margin puts the anchor at 1.7 s.
    const run = harness({
      fragment: "HEY",
      fragmentEndSeconds: 0.95,
      firesOnPacket: 10,
      scores: [0.9],
    });
    await run.feed(16);
    expect(run.windows).toHaveLength(0);
    await run.feed(1);

    expect(run.windows).toHaveLength(1);
    expect(run.windows[0]?.length).toBe(27_200);
    expect(lastPacketIn(run.windows[0])).toBe(17);
    run.lifecycle.close();
  });

  test("scores each configured window in order and wakes on the first that passes", async () => {
    const run = harness({
      fragment: "BOT",
      fragmentEndSeconds: 0.5,
      firesOnPacket: 10,
      scores: [0.2, 0.5, 0.7],
      offsetsMs: [100, -100, 0],
    });
    await run.feed(10);

    expect(run.windows.map((window) => window.length)).toEqual([
      8800, 10_400, 12_000,
    ]);
    expect(run.wakes.count).toBe(1);
    expect(run.decisions).toEqual([
      expect.objectContaining({ accepted: true, score: 0.7, fragment: "BOT" }),
    ]);
    run.lifecycle.close();
  });

  test("rejects once with the best window score after every window fails", async () => {
    const run = harness({
      fragment: "BOT",
      fragmentEndSeconds: 0.5,
      firesOnPacket: 10,
      scores: [0.1, 0.4, 0.3],
      offsetsMs: [-100, 0, 100],
    });
    await run.feed(10);

    expect(run.windows).toHaveLength(3);
    expect(run.wakes.count).toBe(0);
    expect(run.decisions).toEqual([
      expect.objectContaining({ accepted: false, score: 0.4, fragment: "BOT" }),
    ]);
    expect(run.endpoints).toEqual(["local-rejected"]);
    run.lifecycle.close();
  });
});
