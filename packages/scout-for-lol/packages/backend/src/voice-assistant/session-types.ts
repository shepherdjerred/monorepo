import type { VoiceQuestionOutcome } from "#src/analytics/product-analytics.ts";
import type { AbilitySlot } from "@scout-for-lol/data";
import type { CompletedVoiceTurn } from "@shepherdjerred/voice-assistant";
import type { StartedVoiceExplore } from "#src/voice-assistant/explore-adapter.ts";

export type VoiceTurn = Pick<
  CompletedVoiceTurn,
  "userId" | "pcm16k" | "activatedAtMs" | "followUp"
>;

export type TurnAudioClock = {
  firstAudioAtMs: () => number | undefined;
  markFirstAudio: () => void;
};

export type BackgroundCompletionInput = {
  started: Promise<StartedVoiceExplore>;
  userId: string;
  usedFollowUp: boolean;
  activatedAtMs: number;
  firstAudioAtMs: () => number | undefined;
  markFirstAudio: () => void;
};

export type VoiceQuestionObservation = {
  readonly outcome: VoiceQuestionOutcome;
  readonly wakeToReplySeconds: number | undefined;
  readonly champion: string | undefined;
  readonly abilitySlot: AbilitySlot | undefined;
};
