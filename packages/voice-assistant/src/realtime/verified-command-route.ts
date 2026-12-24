import type { AssistantAudioSink } from "@shepherdjerred/voice-assistant/assistant-sink.ts";
import type { VoiceMutationGate } from "@shepherdjerred/voice-assistant/mutation-gate.ts";
import type { VoiceAttemptHandle } from "./attempt.ts";

export type RealtimeVerifiedCommandRouteInput = {
  readonly command: string;
  readonly transcript: string;
  readonly signal: AbortSignal;
  readonly mutationGate: VoiceMutationGate;
  readonly attempt: VoiceAttemptHandle;
  readonly assistantAudio: AssistantAudioSink;
};

export type RealtimeVerifiedCommandRouteResult =
  | {
      readonly handled: true;
      readonly toolCalls?: readonly string[];
      readonly assistantText?: string;
      readonly mutated?: boolean;
    }
  | {
      readonly handled: false;
    };

export type RealtimeVerifiedCommandRouter = (
  input: RealtimeVerifiedCommandRouteInput,
) => Promise<RealtimeVerifiedCommandRouteResult>;
