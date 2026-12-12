import { describe, expect, test } from "vitest";
import { trace } from "@opentelemetry/api";
import {
  createNoopVoiceMetrics,
  NOOP_VOICE_LOGGER,
  VoiceAudioLifecycle,
  type CompletedVoiceTurn,
  type LocalVoiceModels,
  type VoiceAttemptHandle,
  type VoiceAudioInput,
  type WakeCandidateEvidence,
} from "@shepherdjerred/voice-assistant";

function audio(userId: string, marker: number): VoiceAudioInput {
  return { userId, opus: new Uint8Array([marker]) };
}

// The consumer-injected equivalents of streambot's production wiring: a test tail table
// (one contract with the fake detector's fragments) and noop metric/observability ports.
const TEST_FRAGMENT_TAIL_MS: Readonly<Record<string, number>> = { HEY: 600 };
const TEST_PORTS = {
  fragmentTailMs: TEST_FRAGMENT_TAIL_MS,
  metrics: createNoopVoiceMetrics().lifecycle,
  observability: { logger: NOOP_VOICE_LOGGER, stagePrefix: "test.voice" },
} as const;

function fakeModels(wakeOn: number, vadEndsOn: number): LocalVoiceModels {
  return {
    runtime: "native",
    createKeywordDetector: () => ({
      accept: (samples) =>
        samples[0] === wakeOn
          ? {
              detector: "sherpa",
              phrase: "HEY",
              score: null,
              fragmentEndSeconds: null,
            }
          : null,
      reset: () => {
        /* fake has no retained keyword state */
      },
      close: () => {
        /* fake has no native handle */
      },
    }),
    createVad: () => {
      let completed = false;
      return {
        accept: (samples) => {
          if (samples[0] === vadEndsOn) completed = true;
        },
        isSpeechActive: () => true,
        hasCompletedSpeech: () => completed,
        flush: () => {
          /* fake completes synchronously */
        },
        reset: () => {
          /* fake has no retained VAD state */
        },
        close: () => {
          /* fake has no native handle */
        },
      };
    },
    verifyWakePhrase: () => Promise.resolve({ accepted: true, score: 0.9 }),
    close: () => Promise.resolve(),
  };
}

function recordingAttempt() {
  const finishes: string[] = [];
  const endpoints: string[] = [];
  const handle: VoiceAttemptHandle = {
    captureId: crypto.randomUUID(),
    traceId: undefined,
    run: async (fn) => await fn(),
    runStage: async (_name, _attributes, fn) => {
      const span = trace.getTracer("voice-lifecycle-test").startSpan("test");
      try {
        return await fn(span);
      } finally {
        span.end();
      }
    },
    recordStage: () => null,
    localVerification: () => null,
    endpoint: (evidence) => endpoints.push(evidence.reason),
    transcription: () => null,
    spokenCommand: () => null,
    replyTranscript: () => null,
    tool: () => null,
    cloudOutcome: () => null,
    cloudUsage: () => null,
    reply: () => null,
    finish: (outcome) => finishes.push(outcome),
  };
  return { handle, finishes, endpoints };
}

type LifecycleOptions = ConstructorParameters<typeof VoiceAudioLifecycle>[0];

function createLifecycle(
  options: Partial<LifecycleOptions> & Pick<LifecycleOptions, "onTurn">,
  { useProductionVerificationDelay = false } = {},
): VoiceAudioLifecycle {
  return new VoiceAudioLifecycle({
    ...TEST_PORTS,
    models: fakeModels(2, 4),
    preRollMs: 1200,
    maxUtteranceMs: 15_000,
    ...(useProductionVerificationDelay ? {} : { verificationDelayMs: 0 }),
    postVerificationMs: 0,
    createDecoder: () => ({
      decode: (opus) => new Float32Array([opus[0] ?? 0]),
      close: () => {
        /* fake has no decoder handle */
      },
    }),
    ...options,
  });
}

describe("VoiceAudioLifecycle", () => {
  test("holds a typed candidate for the 1,250 ms production fallback window, rejects locally, and zeros verifier audio", async () => {
    const nowMs = 42;
    let verificationCalls = 0;
    const verificationAudio: { value: Float32Array | null } = { value: null };
    const candidates: WakeCandidateEvidence[] = [];
    const models = fakeModels(2, 4);
    const lifecycle = createLifecycle(
      {
        models: {
          ...models,
          verifyWakePhrase: (samples) => {
            verificationCalls += 1;
            verificationAudio.value = samples;
            return Promise.resolve({ accepted: false, score: 0.2 });
          },
        },
        preRollMs: 2000,
        maxUtteranceMs: 15_000,
        now: () => nowMs,
        createDecoder: () => ({
          decode: (opus) => {
            const samples = new Float32Array(8000);
            samples.fill((opus[0] ?? 0) / 10);
            samples[0] = opus[0] ?? 0;
            return samples;
          },
          close: () => {
            /* fake has no decoder handle */
          },
        }),
        onCandidate: (candidate) => {
          candidates.push(candidate);
        },
        onTurn: () =>
          Promise.reject(new Error("rejected wake reached command")),
      },
      { useProductionVerificationDelay: true },
    );

    lifecycle.accept(audio("speaker-a", 2));
    expect(verificationCalls).toBe(0);
    lifecycle.accept(audio("speaker-b", 4));
    lifecycle.accept(audio("speaker-a", 3));
    expect(verificationCalls).toBe(0);
    lifecycle.accept(audio("speaker-a", 3));
    expect(verificationCalls).toBe(0);
    lifecycle.accept(audio("speaker-a", 3));
    expect(verificationCalls).toBe(1);
    await Bun.sleep(0);

    expect(candidates).toEqual([
      {
        detector: "sherpa",
        phrase: "HEY",
        score: null,
        fragmentEndSeconds: null,
        userId: "speaker-a",
        detectedAtMs: 42,
      },
    ]);
    const clearedVerificationAudio = verificationAudio.value;
    if (clearedVerificationAudio === null) {
      throw new Error("Expected verifier audio evidence");
    }
    expect(clearedVerificationAudio.every((sample) => sample === 0)).toBe(true);
    lifecycle.close();
  });

  test("makes no command call before wake and locks the turn to its speaker", async () => {
    const turns: string[] = [];
    const lifecycle = createLifecycle({
      onTurn: async (turn) => {
        turns.push(turn.userId);
      },
    });
    lifecycle.accept(audio("speaker-a", 1));
    expect(turns).toEqual([]);
    lifecycle.accept(audio("speaker-a", 2));
    lifecycle.accept(audio("speaker-b", 4));
    lifecycle.accept(audio("speaker-a", 3));
    lifecycle.accept(audio("speaker-a", 4));
    await Promise.resolve();
    expect(turns).toEqual(["speaker-a"]);
    lifecycle.close();
  });

  test("allows a back-to-back wake after the prior transaction completes", async () => {
    const turns: string[] = [];
    const lifecycle = createLifecycle({
      preRollMs: 0,
      onTurn: async (turn) => {
        turns.push(turn.userId);
      },
    });
    lifecycle.accept(audio("speaker-a", 2));
    lifecycle.accept(audio("speaker-a", 4));
    await Promise.resolve();
    await Promise.resolve();
    lifecycle.accept(audio("speaker-b", 2));
    lifecycle.accept(audio("speaker-b", 4));
    await Promise.resolve();
    expect(turns).toEqual(["speaker-a", "speaker-b"]);
    lifecycle.close();
  });

  test("retains wake pre-roll and makes the completed transaction single-flight", async () => {
    const turnBarrier = Promise.withResolvers<true>();
    const delivered: number[][] = [];
    const lifecycle = createLifecycle({
      onTurn: async (turn) => {
        delivered.push([...turn.pcm16k]);
        await turnBarrier.promise;
      },
    });
    lifecycle.accept(audio("speaker-a", 1));
    lifecycle.accept(audio("speaker-a", 2));
    lifecycle.accept(audio("speaker-a", 4));
    lifecycle.accept(audio("speaker-b", 2));
    lifecycle.accept(audio("speaker-b", 4));
    await Promise.resolve();
    await Promise.resolve();
    expect(delivered).toEqual([[1, 2, 4]]);

    turnBarrier.resolve(true);
    await Bun.sleep(0);
    lifecycle.accept(audio("speaker-b", 2));
    lifecycle.accept(audio("speaker-b", 4));
    await Bun.sleep(0);
    expect(delivered).toHaveLength(2);
    lifecycle.close();
  });

  test("pads bounded input through the full provisional verification interval", async () => {
    let verifierSamples = 0;
    const models = fakeModels(2, 4);
    const lifecycle = new VoiceAudioLifecycle({
      ...TEST_PORTS,
      models: {
        ...models,
        verifyWakePhrase: (samples) => {
          verifierSamples = samples.length;
          return Promise.resolve({ accepted: true, score: 0.9 });
        },
      },
      preRollMs: 2000,
      maxUtteranceMs: 15_000,
      postVerificationMs: 0,
      createDecoder: () => ({
        decode: (opus) => new Float32Array([opus[0] ?? 0]),
        close: () => {
          /* fake has no decoder handle */
        },
      }),
      onTurn: () => Promise.resolve(),
    });
    lifecycle.accept(audio("speaker-a", 2));
    lifecycle.finishInput();
    await Bun.sleep(0);
    expect(verifierSamples).toBe(20_001);
    lifecycle.close();
  });
});

describe("VoiceAudioLifecycle endpointing and cleanup", () => {
  test("ends a locally rejected attempt exactly once with its verifier audio", async () => {
    const attempt = recordingAttempt();
    const models = fakeModels(2, 4);
    const lifecycle = createLifecycle({
      models: {
        ...models,
        verifyWakePhrase: () =>
          Promise.resolve({ accepted: false, score: 0.1 }),
      },
      preRollMs: 0,
      beginAttempt: () => attempt.handle,
      onTurn: () => Promise.reject(new Error("rejected wake reached turn")),
    });

    lifecycle.accept(audio("speaker-a", 2));
    lifecycle.accept(audio("speaker-a", 3));
    await Bun.sleep(0);
    lifecycle.close();

    expect(attempt.endpoints).toEqual(["local-rejected"]);
    expect(attempt.finishes).toEqual(["local-rejected"]);
  });

  test("ends a closed candidate exactly once", () => {
    const attempt = recordingAttempt();
    const lifecycle = createLifecycle({
      preRollMs: 0,
      verificationDelayMs: 200,
      beginAttempt: () => attempt.handle,
      onTurn: () => Promise.reject(new Error("closed wake reached turn")),
    });

    lifecycle.accept(audio("speaker-a", 2));
    lifecycle.close();
    lifecycle.close();

    expect(attempt.endpoints).toEqual(["closed"]);
    expect(attempt.finishes).toEqual(["closed"]);
  });

  test("ends a delivery failure exactly once", async () => {
    const attempt = recordingAttempt();
    const lifecycle = createLifecycle({
      preRollMs: 0,
      beginAttempt: () => attempt.handle,
      onTurn: () => Promise.reject(new Error("delivery failed")),
    });

    lifecycle.accept(audio("speaker-a", 2));
    lifecycle.accept(audio("speaker-a", 4));
    await Bun.sleep(0);
    lifecycle.close();

    expect(attempt.endpoints).toEqual(["vad"]);
    expect(attempt.finishes).toEqual(["delivery-error"]);
  });

  test("primes VAD with pre-roll while retaining it for submission", async () => {
    const vadInputs: number[] = [];
    const turns: number[][] = [];
    let speech = false;
    let completed = false;
    const lifecycle = new VoiceAudioLifecycle({
      ...TEST_PORTS,
      models: {
        runtime: "native",
        createKeywordDetector: () => ({
          accept: (samples) =>
            samples[0] === 2
              ? {
                  detector: "sherpa",
                  phrase: "HEY",
                  score: null,
                  fragmentEndSeconds: null,
                }
              : null,
          reset: () => {
            /* fake has no retained keyword state */
          },
          close: () => {
            /* fake has no native handle */
          },
        }),
        createVad: () => ({
          accept: (samples) => {
            const marker = samples[0] ?? 0;
            vadInputs.push(marker);
            if (marker > 0) speech = true;
            if (marker === 0 && speech) completed = true;
          },
          isSpeechActive: () => speech,
          hasCompletedSpeech: () => completed,
          flush: () => {
            /* fake completes synchronously */
          },
          reset: () => {
            speech = false;
            completed = false;
          },
          close: () => {
            /* fake has no native handle */
          },
        }),
        verifyWakePhrase: () => Promise.resolve({ accepted: true, score: 0.9 }),
        close: () => Promise.resolve(),
      },
      preRollMs: 1200,
      maxUtteranceMs: 15_000,
      verificationDelayMs: 0,
      postVerificationMs: 0,
      createDecoder: () => ({
        decode: (opus) => new Float32Array([opus[0] ?? 0]),
        close: () => {
          /* fake has no decoder handle */
        },
      }),
      onTurn: (turn) => {
        turns.push([...turn.pcm16k]);
        return Promise.resolve();
      },
    });

    lifecycle.accept(audio("speaker-a", 1));
    lifecycle.accept(audio("speaker-a", 2));
    lifecycle.accept(audio("speaker-a", 3));
    lifecycle.accept(audio("speaker-a", 0));
    await Promise.resolve();
    await Promise.resolve();

    expect(vadInputs).toEqual([1, 2, 3, 0]);
    expect(turns).toEqual([[1, 2, 3, 0]]);
    lifecycle.close();
  });

  test("abandons a wake with no command speech at the utterance timeout", async () => {
    const abandoned: string[] = [];
    const models = fakeModels(2, 4);
    const lifecycle = new VoiceAudioLifecycle({
      ...TEST_PORTS,
      models: {
        ...models,
        createVad: () => ({
          accept: () => {
            /* silence remains inactive */
          },
          isSpeechActive: () => false,
          hasCompletedSpeech: () => false,
          flush: () => {
            /* fake flush is synchronous */
          },
          reset: () => {
            /* fake has no retained VAD state */
          },
          close: () => {
            /* fake has no native handle */
          },
        }),
      },
      preRollMs: 0,
      maxUtteranceMs: 1,
      verificationDelayMs: 0,
      postVerificationMs: 0,
      createDecoder: () => ({
        decode: (opus) => new Float32Array([opus[0] ?? 0]),
        close: () => {
          /* fake has no decoder handle */
        },
      }),
      onAbandoned: (reason) => abandoned.push(reason),
      onTurn: () =>
        Promise.reject(new Error("silent turn must not be delivered")),
    });
    lifecycle.accept(audio("speaker-a", 2));
    await Bun.sleep(5);
    expect(abandoned).toEqual(["timeout"]);
    lifecycle.close();
  });
});

describe("VoiceAudioLifecycle timeout isolation", () => {
  test("a late verifier cannot revive a timed-out attempt or contaminate the next turn", async () => {
    const firstVerification = Promise.withResolvers<{
      accepted: boolean;
      score: number;
    }>();
    const attempts = [recordingAttempt(), recordingAttempt()];
    const turns: string[] = [];
    let verificationCalls = 0;
    let attemptIndex = 0;
    const models = fakeModels(2, 4);
    const lifecycle = new VoiceAudioLifecycle({
      ...TEST_PORTS,
      models: {
        ...models,
        verifyWakePhrase: () => {
          verificationCalls += 1;
          return verificationCalls === 1
            ? firstVerification.promise
            : Promise.resolve({ accepted: true, score: 0.9 });
        },
      },
      preRollMs: 0,
      maxUtteranceMs: 1,
      verificationDelayMs: 0,
      postVerificationMs: 0,
      createDecoder: () => ({
        decode: (opus) => new Float32Array([opus[0] ?? 0]),
        close: () => null,
      }),
      beginAttempt: () => {
        const attempt = attempts[attemptIndex];
        if (attempt === undefined) throw new Error("Unexpected voice attempt");
        attemptIndex += 1;
        return attempt.handle;
      },
      onTurn: (turn) => {
        turns.push(turn.userId);
        return Promise.resolve();
      },
    });

    lifecycle.accept(audio("speaker-a", 2));
    lifecycle.accept(audio("speaker-a", 3));
    await Bun.sleep(5);
    expect(attempts[0]?.endpoints).toEqual(["timeout"]);
    expect(attempts[0]?.finishes).toEqual(["timeout"]);

    firstVerification.resolve({ accepted: true, score: 0.9 });
    await Bun.sleep(0);
    lifecycle.accept(audio("speaker-b", 2));
    lifecycle.accept(audio("speaker-b", 4));
    await Bun.sleep(0);

    expect(turns).toEqual(["speaker-b"]);
    expect(attempts[0]?.endpoints).toEqual(["timeout"]);
    expect(attempts[0]?.finishes).toEqual(["timeout"]);
    lifecycle.close();
  });
});

type TickerHarness = {
  nowMs: { value: number };
  tick: () => void;
  created: () => number;
  stopped: () => number;
  createSilenceTicker: (onTick: () => void, intervalMs: number) => () => void;
  now: () => number;
};

function tickerHarness(): TickerHarness {
  const nowMs = { value: 0 };
  let onTick: (() => void) | null = null;
  let created = 0;
  let stopped = 0;
  const stop = (): void => {
    stopped += 1;
  };
  return {
    nowMs,
    tick: () => {
      if (onTick === null) throw new Error("no silence ticker is active");
      onTick();
    },
    created: () => created,
    stopped: () => stopped,
    createSilenceTicker: (callback) => {
      created += 1;
      onTick = callback;
      return stop;
    },
    now: () => nowMs.value,
  };
}

describe("VoiceAudioLifecycle DTX endpointing", () => {
  test("endpoints on wall-clock silence when the client's DTX stops the packet stream", async () => {
    const ticker = tickerHarness();
    const turns: { userId: string; sampleCount: number }[] = [];
    const lifecycle = createLifecycle({
      // vadEndsOn 0: the fake VAD completes on a silence chunk, like Silero after real silence.
      models: fakeModels(2, 0),
      now: ticker.now,
      createSilenceTicker: ticker.createSilenceTicker,
      onTurn: async (turn) => {
        turns.push({ userId: turn.userId, sampleCount: turn.pcm16k.length });
      },
    });

    lifecycle.accept(audio("speaker-a", 2));
    lifecycle.accept(audio("speaker-a", 3));
    await Bun.sleep(0);
    // The speaker stopped talking: no more packets ever arrive. Without silence injection this
    // turn could only end at the 15 s max-utterance timeout.
    expect(turns).toEqual([]);

    ticker.nowMs.value += 200;
    ticker.tick();
    await Promise.resolve();
    expect(turns).toEqual([{ userId: "speaker-a", sampleCount: 1602 }]);
    expect(ticker.stopped()).toBe(1);
    lifecycle.close();
  });

  test("fills the verification window from wall-clock silence so a wake in DTX still verifies", async () => {
    const ticker = tickerHarness();
    let verificationCalls = 0;
    const turns: string[] = [];
    const models = fakeModels(2, 0);
    const lifecycle = createLifecycle({
      models: {
        ...models,
        verifyWakePhrase: (samples) => {
          verificationCalls += 1;
          return models.verifyWakePhrase(samples);
        },
      },
      // 200 ms of post-candidate audio required before the verifier can score.
      verificationDelayMs: 200,
      now: ticker.now,
      createSilenceTicker: ticker.createSilenceTicker,
      onTurn: async (turn) => {
        turns.push(turn.userId);
      },
    });

    lifecycle.accept(audio("speaker-a", 2));
    lifecycle.accept(audio("speaker-a", 3));
    expect(verificationCalls).toBe(0);

    // DTX silence fills the remaining window; the wake is not lost.
    ticker.nowMs.value += 200;
    ticker.tick();
    ticker.tick();
    await Bun.sleep(0);
    expect(verificationCalls).toBe(1);
    expect(turns).toEqual(["speaker-a"]);
    lifecycle.close();
  });

  test("creates no ticker before a candidate and stops it on rejection and close", async () => {
    const ticker = tickerHarness();
    const models = fakeModels(2, 0);
    const lifecycle = createLifecycle({
      models: {
        ...models,
        verifyWakePhrase: () => Promise.resolve({ accepted: false, score: 0 }),
      },
      now: ticker.now,
      createSilenceTicker: ticker.createSilenceTicker,
      onTurn: () => Promise.reject(new Error("rejected wake reached command")),
    });

    lifecycle.accept(audio("speaker-a", 1));
    expect(ticker.created()).toBe(0);

    lifecycle.accept(audio("speaker-a", 2));
    expect(ticker.created()).toBe(1);
    lifecycle.accept(audio("speaker-a", 3));
    await Bun.sleep(0);
    expect(ticker.stopped()).toBe(1);

    lifecycle.accept(audio("speaker-a", 2));
    expect(ticker.created()).toBe(2);
    lifecycle.close();
    expect(ticker.stopped()).toBe(2);
  });

  test("injects nothing while packets are still arriving within the gap threshold", async () => {
    const ticker = tickerHarness();
    let verificationCalls = 0;
    const models = fakeModels(2, 0);
    const lifecycle = createLifecycle({
      models: {
        ...models,
        verifyWakePhrase: (samples) => {
          verificationCalls += 1;
          return models.verifyWakePhrase(samples);
        },
      },
      verificationDelayMs: 200,
      now: ticker.now,
      createSilenceTicker: ticker.createSilenceTicker,
      onTurn: () => Promise.reject(new Error("no turn should complete")),
    });

    lifecycle.accept(audio("speaker-a", 2));
    // Jitter, not DTX: the gap is below the threshold, so a tick injects nothing and the
    // verification window stays unfilled.
    ticker.nowMs.value += 50;
    ticker.tick();
    ticker.tick();
    await Bun.sleep(0);
    expect(verificationCalls).toBe(0);
    lifecycle.close();
  });
});

describe("VoiceAudioLifecycle failure containment", () => {
  test("rebuilds a speaker whose decoder throws instead of wedging wake detection", async () => {
    const decodeErrors: unknown[] = [];
    const turns: string[] = [];
    let decodeCalls = 0;
    const lifecycle = new VoiceAudioLifecycle({
      ...TEST_PORTS,
      models: fakeModels(2, 4),
      preRollMs: 1200,
      maxUtteranceMs: 15_000,
      verificationDelayMs: 0,
      postVerificationMs: 0,
      createDecoder: () => ({
        decode: (opus) => {
          decodeCalls += 1;
          if (decodeCalls === 1) throw new Error("wedged libav context");
          return new Float32Array([opus[0] ?? 0]);
        },
        close: () => {
          /* fake has no decoder handle */
        },
      }),
      onDecodeError: (error) => decodeErrors.push(error),
      onTurn: async (turn) => {
        turns.push(turn.userId);
      },
    });

    lifecycle.accept(audio("speaker-a", 1));
    expect(decodeErrors).toHaveLength(1);
    expect(turns).toEqual([]);

    // The next packets rebuild the speaker's decoder/detector and a wake still completes.
    lifecycle.accept(audio("speaker-a", 2));
    lifecycle.accept(audio("speaker-a", 3));
    lifecycle.accept(audio("speaker-a", 4));
    await Promise.resolve();
    expect(turns).toEqual(["speaker-a"]);
    lifecycle.close();
  });

  test("a fragment missing from the tail table throws before any turn state is provisioned", async () => {
    const turns: string[] = [];
    let vads = 0;
    let vadCloses = 0;
    const models = fakeModels(2, 4);
    const lifecycle = new VoiceAudioLifecycle({
      ...TEST_PORTS,
      models: {
        ...models,
        createKeywordDetector: () => ({
          accept: (samples) =>
            samples[0] === 2
              ? {
                  detector: "sherpa",
                  phrase: "UNDECLARED_FRAGMENT",
                  score: null,
                  // A timestamp forces the per-fragment tail path, which must reject an
                  // undeclared fragment.
                  fragmentEndSeconds: 0.5,
                }
              : samples[0] === 5
                ? {
                    detector: "sherpa",
                    phrase: "HEY",
                    score: null,
                    fragmentEndSeconds: null,
                  }
                : null,
          reset: () => {
            /* fake has no retained keyword state */
          },
          close: () => {
            /* fake has no native handle */
          },
        }),
        createVad: () => {
          vads += 1;
          const vad = models.createVad();
          return {
            ...vad,
            close: () => {
              vadCloses += 1;
              vad.close();
            },
          };
        },
      },
      preRollMs: 1200,
      maxUtteranceMs: 15_000,
      verificationDelayMs: 0,
      postVerificationMs: 0,
      createDecoder: () => ({
        decode: (opus) => new Float32Array([opus[0] ?? 0]),
        close: () => {
          /* fake has no decoder handle */
        },
      }),
      onTurn: async (turn) => {
        turns.push(turn.userId);
      },
    });

    // The packaging bug fails loudly, before a VAD or a max-utterance timer exists.
    expect(() => {
      lifecycle.accept(audio("speaker-a", 2));
    }).toThrow("No verification tail is defined for fragment");
    expect(vads).toBe(0);
    expect(turns).toEqual([]);

    // The lifecycle is still coherent: a later declared wake completes normally, and no stray
    // timer from the failed provision exists to time it out.
    lifecycle.accept(audio("speaker-a", 5));
    lifecycle.accept(audio("speaker-a", 3));
    lifecycle.accept(audio("speaker-a", 4));
    await Promise.resolve();
    expect(turns).toEqual(["speaker-a"]);
    expect(vads).toBe(1);
    lifecycle.close();
    expect(vadCloses).toBe(1);
  });
});

describe("VoiceAudioLifecycle short-command DTX endpointing", () => {
  for (const mode of ["dtx", "packets"] as const)
    test(`endpoints a short command followed by ${mode} silence`, async () => {
      // Models a real Silero VAD requiring 200 ms of speech followed by 650 ms silence.
      const frameSamples = 320;
      let nowMs = 1000;
      const ticker: { tick: (() => void) | null } = { tick: null };
      const turns: CompletedVoiceTurn[] = [];
      const endpointReasons: string[] = [];
      let primedSamples = 0;

      const sileroLikeModels: LocalVoiceModels = {
        runtime: "native",
        createKeywordDetector: () => ({
          accept: (samples) =>
            samples[0] === 0.75
              ? {
                  detector: "sherpa",
                  phrase: "HEY",
                  score: null,
                  fragmentEndSeconds: null,
                }
              : null,
          reset: () => {
            /* fake detector has no reset state */
          },
          close: () => {
            /* fake detector has no native handle */
          },
        }),
        createVad: () => {
          let speechSamples = 0;
          let silenceAfterSpeech = 0;
          let speechActive = false;
          let completed = false;
          return {
            accept: (samples) => {
              if (nowMs <= 1620) primedSamples += samples.length;
              let energy = 0;
              for (const s of samples) energy += Math.abs(s);
              const isSpeech = energy / samples.length > 0.1;
              if (isSpeech) {
                speechSamples += samples.length;
                silenceAfterSpeech = 0;
                if (speechSamples >= 3200) speechActive = true;
              } else if (speechActive) {
                silenceAfterSpeech += samples.length;
                if (silenceAfterSpeech >= 10_400) completed = true;
              }
            },
            isSpeechActive: () => speechActive,
            hasCompletedSpeech: () => completed,
            flush: () => {
              /* fake flush is synchronous */
            },
            reset: () => {
              /* fake has no reset state */
            },
            close: () => {
              /* fake has no native handle */
            },
          };
        },
        verifyWakePhrase: () =>
          Promise.resolve({ accepted: true, score: 0.92 }),
        close: () => Promise.resolve(),
      };

      const lifecycle = new VoiceAudioLifecycle({
        ...TEST_PORTS,
        models: sileroLikeModels,
        preRollMs: 2000,
        maxUtteranceMs: 15_000,
        verificationDelayMs: 0,
        postVerificationMs: 300,
        dtxGapMs: 120,
        dtxTickMs: 100,
        now: () => nowMs,
        createSilenceTicker: (onTick) => {
          ticker.tick = onTick;
          return () => {
            ticker.tick = null;
          };
        },
        createDecoder: () => ({
          decode: (opus) => {
            const out = new Float32Array(frameSamples);
            out.fill((opus[0] ?? 0) / 100);
            return out;
          },
          close: () => {
            /* fake decoder has no native handle */
          },
        }),
        onEndpoint: ({ reason }) => endpointReasons.push(reason),
        onTurn: (turn) => {
          turns.push(turn);
          return Promise.resolve();
        },
      });

      // 31 speech frames (620 ms), with Sherpa firing on the final frame.
      for (let index = 0; index < 30; index += 1) {
        nowMs += 20;
        lifecycle.accept({ userId: "speaker-a", opus: new Uint8Array([50]) });
      }
      nowMs += 20;
      lifecycle.accept({ userId: "speaker-a", opus: new Uint8Array([75]) });
      expect(primedSamples).toBe(8000);
      await Promise.resolve();

      if (mode === "dtx") {
        nowMs += 150;
        for (let tick = 0; tick < 7; tick += 1) {
          nowMs += 100;
          ticker.tick?.();
          await Promise.resolve();
        }
      } else {
        for (let frame = 0; frame < 33; frame += 1) {
          nowMs += 20;
          lifecycle.accept({ userId: "speaker-a", opus: new Uint8Array([0]) });
          await Promise.resolve();
        }
      }

      expect(turns).toHaveLength(1);
      expect(endpointReasons).toEqual(["vad"]);
      lifecycle.close();
    });
});
