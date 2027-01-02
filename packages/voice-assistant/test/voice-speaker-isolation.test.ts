import { describe, expect, test } from "vitest";
import {
  createNoopVoiceMetrics,
  NOOP_VOICE_LOGGER,
  VoiceAudioLifecycle,
  type CompletedVoiceTurn,
  type LocalVoiceModels,
} from "@shepherdjerred/voice-assistant";
import { createMarkerLocalVoiceModels } from "@shepherdjerred/voice-assistant/testing.ts";

// Each packet decodes to 100 ms of audio filled with its first byte. Speaker A talks in 1s and
// says the wake fragment as 11; speaker B talks in 2s and wakes with 12. A packet of 9 ends
// speech for the VAD. The phrase verifier scores a window by whose audio it holds.
const PACKET_SAMPLES = 1600;
const A = { userId: "speaker-a", talk: 1, wake: 11 } as const;
const B = { userId: "speaker-b", talk: 2, wake: 12 } as const;
const VAD_END = 9;

type Detector = { readonly heard: number[]; closed: boolean };

function noop(): void {
  // Fakes hold no native handle and no stream state.
}

async function flushMicrotasks(turns = 6): Promise<void> {
  for (let i = 0; i < turns; i += 1) {
    await Promise.resolve();
  }
}

function harness(scores: { readonly a: number; readonly b: number }) {
  const detectors: Detector[] = [];
  const endpoints: string[] = [];
  const drops: string[] = [];
  const candidates: string[] = [];
  const turns: CompletedVoiceTurn[] = [];
  const turnGate: { release: () => void } = { release: noop };
  const base = createMarkerLocalVoiceModels({ wakeOn: -1, vadEndsOn: VAD_END });
  const models: LocalVoiceModels = {
    ...base,
    createKeywordDetector: () => {
      const detector: Detector = { heard: [], closed: false };
      detectors.push(detector);
      return {
        accept: (samples) => {
          const marker = samples[0] ?? 0;
          detector.heard.push(marker);
          return marker === A.wake || marker === B.wake
            ? {
                detector: "sherpa",
                phrase: "HEY",
                score: null,
                fragmentEndSeconds: null,
              }
            : null;
        },
        reset: noop,
        close: () => {
          detector.closed = true;
        },
      };
    },
    verifyWakePhrase: (samples) => {
      const speakerA = samples.includes(A.wake);
      const score = speakerA ? scores.a : scores.b;
      return Promise.resolve({ accepted: score >= 0.6, score });
    },
  };
  const lifecycle = new VoiceAudioLifecycle({
    fragmentTailMs: { HEY: 600 },
    metrics: createNoopVoiceMetrics().lifecycle,
    observability: { logger: NOOP_VOICE_LOGGER, stagePrefix: "test.voice" },
    models,
    preRollMs: 2000,
    maxUtteranceMs: 15_000,
    // Without a fragment timestamp the single window ends two packets after the candidate.
    verificationDelayMs: 200,
    postVerificationMs: 0,
    createSilenceTicker: () => () => null,
    createDecoder: () => ({
      decode: (opus) => new Float32Array(PACKET_SAMPLES).fill(opus[0] ?? 0),
      close: noop,
    }),
    onCandidate: ({ userId }) => candidates.push(userId),
    onEndpoint: ({ reason }) => endpoints.push(reason),
    onInputDrop: (reason) => drops.push(reason),
    onTurn: async (turn) => {
      turns.push(turn);
      await new Promise<void>((resolve) => {
        turnGate.release = resolve;
      });
    },
  });
  const send = async (
    speaker: { readonly userId: string },
    ...markers: number[]
  ): Promise<void> => {
    for (const marker of markers) {
      lifecycle.accept({
        userId: speaker.userId,
        opus: new Uint8Array([marker]),
      });
      await flushMicrotasks();
    }
  };
  const detectorFor = (talk: number): Detector | undefined =>
    detectors.find((detector) => detector.heard.includes(talk));
  return {
    lifecycle,
    endpoints,
    drops,
    candidates,
    turns,
    send,
    detectorFor,
    releaseTurn: async () => {
      turnGate.release();
      await flushMicrotasks();
    },
  };
}

describe("VoiceAudioLifecycle per-speaker wake candidates", () => {
  test("another speaker keeps spotting and raises their own candidate while one is pending", async () => {
    const run = harness({ a: 0.1, b: 0.1 });
    await run.send(A, A.talk, A.wake);
    // A's candidate is pending; B's audio still reaches B's keyword stream.
    await run.send(B, B.talk, B.talk, B.wake);

    expect(run.drops).toEqual([]);
    expect(run.candidates).toEqual([A.userId, B.userId]);
    expect(run.detectorFor(B.talk)?.heard).toEqual([B.talk, B.talk, B.wake]);

    // Each candidate's window fills from its own speaker's audio and is decided independently.
    await run.send(A, A.talk, A.talk);
    await run.send(B, B.talk, B.talk);
    expect(run.endpoints).toEqual(["local-rejected", "local-rejected"]);
    run.lifecycle.close();
  });

  test("a rejection resets only the rejected speaker's state", async () => {
    const run = harness({ a: 0.1, b: 0.1 });
    await run.send(B, B.talk);
    await run.send(A, A.talk, A.wake, A.talk, A.talk);

    expect(run.endpoints).toEqual(["local-rejected"]);
    expect(run.detectorFor(A.talk)?.closed).toBe(true);
    expect(run.detectorFor(B.talk)?.closed).toBe(false);

    // B's keyword stream was never interrupted and still wakes.
    await run.send(B, B.wake);
    expect(run.candidates).toEqual([A.userId, B.userId]);
    run.lifecycle.close();
  });

  test("a verified wake takes the floor and holds the room until its turn is delivered", async () => {
    const run = harness({ a: 0.9, b: 0.1 });
    await run.send(A, A.talk, A.wake);
    await run.send(B, B.talk, B.wake);
    // A's window fills and verifies; B's unverified candidate is superseded.
    await run.send(A, A.talk, A.talk);
    expect(run.endpoints).toEqual(["superseded"]);

    await run.send(B, B.talk);
    expect(run.drops).toEqual(["other-speaker"]);

    await run.send(A, VAD_END);
    expect(run.endpoints).toEqual(["superseded", "vad"]);
    expect(run.turns.map((turn) => turn.userId)).toEqual([A.userId]);

    // Nobody is heard while the one assistant turn runs.
    await run.send(B, B.talk);
    expect(run.drops).toEqual(["other-speaker", "transaction-running"]);

    await run.releaseTurn();
    await run.send(B, B.talk, B.wake);
    expect(run.drops).toHaveLength(2);
    expect(run.candidates).toEqual([A.userId, B.userId, B.userId]);
    run.lifecycle.close();
  });
});
