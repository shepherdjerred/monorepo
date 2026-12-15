import { assign, fromPromise, setup } from "xstate";
import type {
  EncoderHandles,
  RawGoLiveContext,
  RawGoLiveDeps,
  RawGoLiveEvent,
  RawGoLiveInput,
  StreamTeardownReason,
} from "./types.ts";

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function eventTeardownReason(event: RawGoLiveEvent): StreamTeardownReason {
  switch (event.type) {
    case "STREAMER_VOICE_DETACHED":
      return "voiceDetached";
    case "GUILD_REMOVED":
      return "guildRemoved";
    case "CHANNEL_DELETED":
      return "channelDeleted";
    case "PRODUCER_FAILED":
      return "producerFailed";
    case "SHUTDOWN":
      return "shutdown";
    case "STOP":
      return "userStop";
    case "START":
    case "VOICE_TARGET_MOVED":
      return "undesired";
  }
}

function terminalError(event: RawGoLiveEvent): string | null {
  if (event.type === "PRODUCER_FAILED") {
    return event.reason;
  }
  return event.type === "STREAMER_VOICE_DETACHED"
    ? (event.reason ?? "streamer voice detached")
    : null;
}

function terminalTransitions<Target extends "terminated" | "stopping">(
  target: Target,
) {
  const transition = {
    target,
    actions: "markTerminalTeardown" as const,
  };
  return {
    STREAMER_VOICE_DETACHED: transition,
    GUILD_REMOVED: transition,
    CHANNEL_DELETED: transition,
    PRODUCER_FAILED: transition,
    SHUTDOWN: transition,
  };
}

const TERMINAL_TO_TERMINATED = terminalTransitions("terminated");

const ACTIVE_TEARDOWN_TRANSITIONS = {
  STOP: { target: "stopping" as const, actions: "markUserStop" as const },
  VOICE_TARGET_MOVED: {
    target: "stopping" as const,
    actions: "moveVoiceTarget" as const,
  },
  ...terminalTransitions("stopping"),
};

const STOPPING_SETTLE_TRANSITIONS = [
  { guard: "isTerminalTeardown" as const, target: "terminated" as const },
  { guard: "hasError" as const, target: "failed" as const },
  { target: "idle" as const },
];

export function createRawGoLiveMachine(deps: RawGoLiveDeps) {
  const machineTypes: {
    context: RawGoLiveContext;
    events: RawGoLiveEvent;
    input: RawGoLiveInput;
  } = {
    context: {
      voiceTarget: { guildId: "", channelId: "" },
      frameSink: null,
      encoder: null,
      retries: 0,
      maxRetries: 0,
      lastError: null,
      teardownReason: null,
    },
    events: { type: "START" },
    input: { voiceTarget: { guildId: "", channelId: "" } },
  };

  return setup({
    types: machineTypes,
    actors: {
      joinVoice: fromPromise(
        ({
          input,
          signal,
        }: {
          input: { readonly target: RawGoLiveContext["voiceTarget"] };
          signal: AbortSignal;
        }) => deps.joinVoice(input, signal),
      ),
      prepareEncoder: fromPromise(({ signal }: { signal: AbortSignal }) =>
        deps.prepareEncoder(signal),
      ),
      runStream: fromPromise(
        ({
          input,
          signal,
        }: {
          input: {
            readonly output: EncoderHandles["output"];
            readonly playing: EncoderHandles["playing"];
          };
          signal: AbortSignal;
        }) => deps.runStream(input, signal),
      ),
      leaveVoice: fromPromise(
        ({ input }: { input: { readonly playing: Promise<void> | null } }) =>
          deps.leaveVoice(input.playing),
      ),
    },
    guards: {
      canRetry: ({ context }) => context.retries < context.maxRetries,
      hasError: ({ context }) => context.lastError !== null,
      isTerminalTeardown: ({ context }) =>
        context.teardownReason === "voiceDetached" ||
        context.teardownReason === "guildRemoved" ||
        context.teardownReason === "channelDeleted" ||
        context.teardownReason === "producerFailed" ||
        context.teardownReason === "shutdown",
    },
    delays: {
      retryDelay: deps.retryDelayMs ?? 2000,
    },
    actions: {
      clearRuntimeHandles: assign({
        frameSink: null,
        encoder: null,
      }),
      clearHealthyState: assign({
        retries: 0,
        lastError: null,
        teardownReason: null,
      }),
      markTerminalTeardown: assign({
        lastError: ({ event }) => terminalError(event),
        teardownReason: ({ event }) => eventTeardownReason(event),
      }),
      markUserStop: assign({
        lastError: null,
        teardownReason: "userStop",
      }),
      moveVoiceTarget: assign({
        voiceTarget: ({ event, context }) =>
          event.type === "VOICE_TARGET_MOVED"
            ? event.target
            : context.voiceTarget,
        lastError: null,
        teardownReason: "undesired",
      }),
      // Update only the voice target, leaving lastError/teardownReason untouched. Used while tearing
      // down (stopping) so a VOICE_TARGET_MOVED arriving mid-teardown keeps the target current
      // without clobbering the in-flight teardown reason that drives stopping's onDone/onError routing.
      updateVoiceTarget: assign({
        voiceTarget: ({ event, context }) =>
          event.type === "VOICE_TARGET_MOVED"
            ? event.target
            : context.voiceTarget,
      }),
      reportFailure: ({ context }) => {
        deps.onFailure?.({
          attempt: context.retries + 1,
          maxRetries: context.maxRetries,
          error: context.lastError,
        });
      },
    },
  }).createMachine({
    id: "rawGoLive",
    initial: "idle",
    context: ({ input }) => ({
      voiceTarget: input.voiceTarget,
      frameSink: null,
      encoder: null,
      retries: 0,
      maxRetries: input.maxRetries ?? 3,
      lastError: null,
      teardownReason: null,
    }),
    states: {
      idle: {
        entry: ["clearRuntimeHandles", "clearHealthyState"],
        on: {
          START: "joining",
          VOICE_TARGET_MOVED: { actions: "moveVoiceTarget" },
          ...TERMINAL_TO_TERMINATED,
        },
      },
      joining: {
        invoke: {
          src: "joinVoice",
          input: ({ context }) => ({ target: context.voiceTarget }),
          onDone: "preparing",
          onError: {
            target: "failed",
            actions: assign({
              lastError: ({ event }) => errorMessage(event.error),
              teardownReason: null,
            }),
          },
        },
        on: ACTIVE_TEARDOWN_TRANSITIONS,
      },
      preparing: {
        invoke: {
          src: "prepareEncoder",
          onDone: {
            target: "streaming",
            actions: assign({
              encoder: ({ event }) => event.output,
              frameSink: ({ event }) => event.output.sink,
              teardownReason: null,
            }),
          },
          onError: {
            target: "stopping",
            actions: assign({
              lastError: ({ event }) => errorMessage(event.error),
            }),
          },
        },
        on: ACTIVE_TEARDOWN_TRANSITIONS,
      },
      streaming: {
        entry: assign({ retries: 0, lastError: null, teardownReason: null }),
        invoke: {
          src: "runStream",
          input: ({ context }) => {
            const encoder = context.encoder;
            if (encoder === null) {
              throw new Error("invariant: encoder missing in streaming state");
            }
            return { output: encoder.output, playing: encoder.playing };
          },
          onDone: {
            target: "stopping",
            actions: assign({
              lastError: "stream ended unexpectedly",
            }),
          },
          onError: {
            target: "stopping",
            actions: assign({
              lastError: ({ event }) => errorMessage(event.error),
            }),
          },
        },
        on: ACTIVE_TEARDOWN_TRANSITIONS,
      },
      stopping: {
        entry: [
          ({ context }) => {
            context.frameSink?.end();
            context.encoder?.stop();
          },
          assign({ frameSink: null }),
        ],
        invoke: {
          src: "leaveVoice",
          input: ({ context }) => ({
            playing: context.encoder?.playing ?? null,
          }),
          onDone: STOPPING_SETTLE_TRANSITIONS,
          onError: STOPPING_SETTLE_TRANSITIONS,
        },
        on: {
          // Keep the voice target current during teardown without clobbering the in-flight
          // teardownReason/lastError — otherwise a move arriving while stopping would be dropped and
          // the machine would later rejoin (or retry) the stale channel.
          VOICE_TARGET_MOVED: { actions: "updateVoiceTarget" },
          SHUTDOWN: { actions: "markTerminalTeardown" },
        },
        exit: assign({ encoder: null }),
      },
      failed: {
        entry: [
          "reportFailure",
          assign({ retries: ({ context }) => context.retries + 1 }),
        ],
        on: {
          // An externally-driven START while failed must respect the same retry budget as the
          // retryDelay auto-transition below — otherwise a SET_DESIRED:true (or reconciler START)
          // arriving mid-backoff would jump straight to joining, bypassing canRetry and the delay
          // and defeating the retry cap. Out of budget → give up to idle.
          START: [{ guard: "canRetry", target: "joining" }, { target: "idle" }],
          STOP: "idle",
          VOICE_TARGET_MOVED: { target: "idle", actions: "moveVoiceTarget" },
          ...TERMINAL_TO_TERMINATED,
        },
        after: {
          retryDelay: [
            { guard: "canRetry", target: "joining" },
            { target: "idle" },
          ],
        },
      },
      terminated: {
        type: "final",
        entry: "clearRuntimeHandles",
      },
    },
  });
}
