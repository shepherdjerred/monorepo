import type {
  EncoderHandles,
  RawGoLiveDeps,
} from "@shepherdjerred/discord-stream-lifecycle/types";
import { encoderFixture } from "./encoder.ts";

// Resolves with a sentinel `true` rather than `void` — the repo's
// no-invalid-void-type rule rejects `void` as a generic type argument.
export type Deferred<T> = {
  promise: Promise<T>;
  resolve: (value: T) => void;
};

export function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

export type StreamMachineHarness = {
  deps: RawGoLiveDeps;
  calls: string[];
  joinTargets: string[];
  encoder: EncoderHandles;
  gates: {
    join: Deferred<true>;
    prepare: Deferred<EncoderHandles>;
    prepareStarted: Deferred<AbortSignal>;
    run: Deferred<true>;
    leave: Deferred<true>;
  };
  signals: { join?: AbortSignal; prepare?: AbortSignal };
};

export function makeStreamMachineHarness(
  overrides: Partial<Pick<RawGoLiveDeps, "retryDelayMs">> = {},
): StreamMachineHarness {
  const calls: string[] = [];
  const joinTargets: string[] = [];
  const encoder = encoderFixture();
  const gates = {
    join: deferred<true>(),
    prepare: deferred<EncoderHandles>(),
    prepareStarted: deferred<AbortSignal>(),
    run: deferred<true>(),
    leave: deferred<true>(),
  };
  gates.join.resolve(true);
  gates.prepare.resolve(encoder);
  gates.leave.resolve(true);
  const signals: { join?: AbortSignal; prepare?: AbortSignal } = {};

  const deps: RawGoLiveDeps = {
    joinVoice: async (input, signal) => {
      calls.push("joinVoice");
      joinTargets.push(input.target.channelId);
      signals.join = signal;
      await gates.join.promise;
    },
    prepareEncoder: async (signal) => {
      calls.push("prepareEncoder");
      signals.prepare = signal;
      gates.prepareStarted.resolve(signal);
      return gates.prepare.promise;
    },
    runStream: async () => {
      calls.push("runStream");
      await gates.run.promise;
    },
    leaveVoice: async () => {
      calls.push("leaveVoice");
      await gates.leave.promise;
    },
    retryDelayMs: overrides.retryDelayMs ?? 20,
  };

  return { deps, calls, joinTargets, encoder, gates, signals };
}
