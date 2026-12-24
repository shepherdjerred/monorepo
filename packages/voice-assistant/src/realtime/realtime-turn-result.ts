export type RealtimeCommandTurnResult = {
  readonly transcript: string | null;
  readonly wakeVerified: boolean;
  readonly mutated: boolean;
  readonly normalizedCommand: string | null;
  readonly toolCalls?: readonly string[];
  readonly assistantText?: string;
  /**
   * Left unset by this package — it has no concept of "clarification". A consumer whose tools
   * can ask a clarifying question computes this itself (see streambot's `realtime-voice.ts`)
   * and augments the result before returning it to its own callers.
   */
  readonly clarificationRequested?: boolean;
};
