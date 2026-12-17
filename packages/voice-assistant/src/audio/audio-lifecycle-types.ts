import type { DiscordOpusDecoder } from "./codecs.ts";
import type {
  KeywordDetectionEvidence,
  LocalVoiceModels,
  VoiceActivityDetector,
} from "@shepherdjerred/voice-assistant/local-models.ts";
import type { VoiceAttemptHandle } from "@shepherdjerred/voice-assistant/realtime/attempt.ts";
import type {
  VoiceLifecycleMetrics,
  VoiceObservability,
} from "@shepherdjerred/voice-assistant/ports.ts";

export type WakeCandidateEvidence = KeywordDetectionEvidence & {
  readonly userId: string;
  readonly detectedAtMs: number;
};

export type LocalWakeVerificationEvidence = {
  readonly accepted: boolean;
  readonly score: number;
  readonly latencyMs: number;
  /** The keyword fragment that raised the candidate; one of the finite keyword-file labels. */
  readonly fragment: string;
};

export type PendingVoiceTurn = {
  readonly userId: string;
  readonly candidate: WakeCandidateEvidence;
  readonly attempt: VoiceAttemptHandle;
  readonly vad: VoiceActivityDetector;
  pcm: Float32Array[];
  sampleCount: number;
  dtxSamples: number;
  postCandidateSamples: number;
  /**
   * Where each phrase-verifier window ends, as absolute sample offsets into `pcm`, ascending.
   * Each window is scored on exactly the two seconds before its end — never on audio that
   * arrived after it — and the first window that passes wakes the turn.
   */
  readonly verificationWindowEnds: readonly number[];
  /** Index into `verificationWindowEnds` of the next window to score. */
  nextVerificationWindow: number;
  /** Highest score among rejected windows, reported when every window rejects. */
  bestRejectedScore: number | null;
  /** When the first window started scoring, for the decision's total latency. */
  firstVerificationStartedAtMs: number | null;
  verificationStartedAtSamples: number;
  postVerificationSamples: number;
  sawSpeech: boolean;
  vadCompleted: boolean;
  localVerified: boolean;
  verificationRunning: boolean;
  inputEnded: boolean;
  timer: ReturnType<typeof setTimeout>;
  lastPacketAtMs: number;
  stopSilenceTicker: () => void;
  readonly followUp: boolean;
};

export type CompletedVoiceTurn = {
  readonly userId: string;
  readonly pcm16k: Float32Array;
  readonly activatedAtMs: number;
  readonly attempt: VoiceAttemptHandle;
  readonly followUp: boolean;
};

export type VoiceAudioLifecycleOptions = {
  readonly models: LocalVoiceModels;
  readonly preRollMs: number;
  readonly maxUtteranceMs: number;
  /**
   * Milliseconds of audio still to come after each matched keyword fragment ends before the
   * wake phrase is complete. One contract with the keyword file: a fragment sherpa can emit
   * that is missing here throws at candidate time (packaging bug, not a runtime condition).
   */
  readonly fragmentTailMs: Readonly<Record<string, number>>;
  readonly metrics: VoiceLifecycleMetrics;
  readonly observability: VoiceObservability;
  readonly verificationDelayMs?: number;
  /**
   * Phrase-verifier window ends, in milliseconds relative to the fragment's anchored phrase end
   * (fragment timestamp + tail + margin). Defaults to `VOICE_VERIFICATION_WINDOW_OFFSETS_MS`.
   */
  readonly verificationWindowOffsetsMs?: readonly number[];
  readonly postVerificationMs?: number;
  readonly onCandidate?: (evidence: WakeCandidateEvidence) => void;
  readonly beginAttempt?: (
    evidence: WakeCandidateEvidence,
  ) => VoiceAttemptHandle;
  readonly onWake?: () => void;
  readonly onLocalVerificationScheduled?: (settled: Promise<void>) => void;
  readonly onLocalVerification?: (
    evidence: LocalWakeVerificationEvidence,
  ) => void;
  readonly onLocalVerificationError?: (error: unknown) => void;
  readonly onDecodeError?: (error: unknown) => void;
  readonly onDecoded?: (input: {
    readonly userId: string;
    readonly pcm16k: Float32Array;
  }) => void;
  readonly onInputDrop?: (
    reason: "closed" | "transaction-running" | "other-speaker",
  ) => void;
  readonly onEndpoint?: (input: {
    readonly reason: string;
    readonly sampleCount: number;
    readonly dtxSamples: number;
    readonly sawSpeech: boolean;
  }) => void;
  readonly onAbandoned?: (reason: "timeout" | "empty" | "closed") => void;
  readonly onTurn: (turn: CompletedVoiceTurn) => Promise<void>;
  /** Same-speaker, short-lived continuation gate controlled by the conversation owner. */
  readonly isFollowUpAllowed?: (userId: string) => boolean;
  readonly now?: () => number;
  readonly createDecoder?: () => Pick<DiscordOpusDecoder, "decode" | "close">;
  readonly createSilenceTicker?: (
    onTick: () => void,
    intervalMs: number,
  ) => () => void;
  readonly dtxGapMs?: number;
  readonly dtxTickMs?: number;
};
