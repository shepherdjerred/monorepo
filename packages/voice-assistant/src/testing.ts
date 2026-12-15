import type {
  LocalVoiceModels,
  VoiceActivityDetector,
} from "./local-models.ts";

function noop(): void {
  /* Stateless fake handle. */
}

/**
 * Marker-driven {@link LocalVoiceModels} double for deterministic unit tests across
 * `@shepherdjerred/voice-assistant` and its consumers.
 */
export function createMarkerLocalVoiceModels(options: {
  wakeOn: number;
  vadEndsOn?: number;
  phrase?: string;
  createVad?: () => VoiceActivityDetector;
}): LocalVoiceModels {
  const { wakeOn, vadEndsOn, phrase = "HEY", createVad } = options;
  return {
    runtime: "native",
    createKeywordDetector: () => ({
      accept: (samples) =>
        samples[0] === wakeOn
          ? {
              detector: "sherpa",
              phrase,
              score: null,
              fragmentEndSeconds: null,
            }
          : null,
      reset: noop,
      close: noop,
    }),
    createVad:
      createVad ??
      (() => {
        let completed = false;
        return {
          accept: (samples) => {
            if (vadEndsOn !== undefined && samples[0] === vadEndsOn) {
              completed = true;
            }
          },
          isSpeechActive: () => true,
          hasCompletedSpeech: () => completed,
          flush: noop,
          reset: noop,
          close: noop,
        };
      }),
    verifyWakePhrase: () => Promise.resolve({ accepted: true, score: 0.9 }),
    close: () => Promise.resolve(),
  };
}
