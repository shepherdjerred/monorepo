import type { DiscordGuildId } from "@scout-for-lol/domain/identity/discord.ts";
import {
  CloudVerificationRateLimiter,
  isQuotaExhaustedError,
  VoiceAudioLifecycle,
  type AssistantAudioSink,
  type LocalVoiceModels,
  type SpokenFeedbackClips,
  type VoiceAudioInput,
} from "@shepherdjerred/voice-assistant";
import { DiscordAccountIdSchema, type AbilitySlot } from "@scout-for-lol/data";
import type { DeliverVoiceConfirmations } from "#src/voice-assistant/confirmations.ts";
import {
  VOICE_FRAGMENT_TAIL_MS,
  VOICE_MAX_UTTERANCE_MS,
  VOICE_PRE_ROLL_MS,
} from "#src/voice-assistant/constants.ts";
import {
  scoutVoiceLifecycleMetrics,
  scoutVoiceObservability,
} from "#src/voice-assistant/metrics-ports.ts";
import {
  scoutVoiceActivationStageLatencySeconds,
  scoutVoiceCloudRequestsTotal,
  scoutVoiceConcurrentTurns,
  scoutVoiceLocalVerificationsTotal,
  scoutVoiceOpenAiFailuresTotal,
  scoutVoiceRateLimitedTotal,
  scoutVoiceTranscriptVerificationsTotal,
  scoutVoiceTurnsTotal,
  scoutVoiceWakeCandidatesTotal,
  scoutVoiceWakeDetectionsTotal,
  scoutVoiceWakeToReplySeconds,
} from "#src/metrics/platform/voice.ts";
import { createLogger } from "#src/logger.ts";
import type { VoiceQuestionOutcome } from "#src/analytics/product-analytics.ts";
import {
  startVoiceExplore,
  type StartedVoiceExplore,
  type VoiceExploreCompletion,
} from "#src/voice-assistant/explore-adapter.ts";
import type {
  synthesizeVoiceAnswer,
  transcribeVoiceQuestion,
} from "@shepherdjerred/voice-assistant/openai-audio.ts";
import {
  speakHeld,
  transcribeHeld,
  type VoiceAudioFailure,
} from "#src/lib/voice-audio-spend.ts";
import {
  VoiceFollowUpWindow,
  VOICE_FOLLOW_UP_LIMIT,
  type ResolvedVoiceCommand,
} from "#src/voice-assistant/follow-up.ts";
import {
  voiceCompletionObservation,
  voiceCompletionText,
} from "#src/voice-assistant/completion.ts";
import { SerializedAssistantOutput } from "#src/voice-assistant/serialized-output.ts";
import type {
  BackgroundCompletionInput,
  TurnAudioClock,
  VoiceTurn,
} from "#src/voice-assistant/session-types.ts";

const logger = createLogger("voice-assistant-session");
const QUICK_ANSWER_MS = 2000;
const LONG_TURN_ACK = "I'm checking that now.";
const BUSY_REPLY = "I'm still working on your last question.";

function recordCloudAudio(stage: "transcription" | "synthesis", ok: boolean) {
  scoutVoiceCloudRequestsTotal.inc({ stage, outcome: "request" });
  scoutVoiceCloudRequestsTotal.inc({
    stage,
    outcome: ok ? "success" : "failure",
  });
  if (!ok) scoutVoiceOpenAiFailuresTotal.inc({ stage });
}

export type VoiceQuestionObservation = {
  readonly outcome: VoiceQuestionOutcome;
  readonly wakeToReplySeconds: number | undefined;
  readonly champion: string | undefined;
  readonly abilitySlot: AbilitySlot | undefined;
};
type VoiceUserProfile = { username: string; avatar: string | null };
export type ScoutVoiceSessionOptions = {
  readonly guildId: DiscordGuildId;
  readonly models: LocalVoiceModels;
  readonly credential: Parameters<typeof transcribeHeld>[0]["credential"];
  readonly createAssistantAudio: () => AssistantAudioSink;
  readonly resolveUserProfile: (userId: string) => Promise<VoiceUserProfile>;
  readonly feedbackClips?: SpokenFeedbackClips;
  readonly onWakeAccepted?: () => void;
  readonly onQuestionObserved?: (observation: VoiceQuestionObservation) => void;
  readonly transcribe?: typeof transcribeVoiceQuestion;
  readonly synthesize?: typeof synthesizeVoiceAnswer;
  readonly startExplore?: typeof startVoiceExplore;
  /** Send the speaker the Confirm buttons a spoken answer prepared. */
  readonly deliverConfirmations?: DeliverVoiceConfirmations;
  readonly audioRequestTimeoutMs?: number;
  readonly now?: () => number;
  readonly setTimer?: (
    callback: () => void,
    ms: number,
  ) => ReturnType<typeof setTimeout>;
};
export class ScoutVoiceSession {
  private readonly lifecycle: VoiceAudioLifecycle;
  private readonly cloudVerificationLimiter: CloudVerificationRateLimiter;
  private readonly followUp: VoiceFollowUpWindow;
  private readonly options: ScoutVoiceSessionOptions;
  private readonly conversations = new Map<string, string>();
  private readonly activeSpeakers = new Set<string>();
  private readonly backgroundAudio = new Set<AbortController>();
  private readonly activeTransactions = new Set<AbortController>();
  private readonly output = new SerializedAssistantOutput();
  private closed = false;

  constructor(options: ScoutVoiceSessionOptions) {
    this.options = options;
    const now = options.now ?? Date.now;
    this.cloudVerificationLimiter = new CloudVerificationRateLimiter(
      now,
      VOICE_FOLLOW_UP_LIMIT + 1,
    );
    this.followUp = new VoiceFollowUpWindow(now);
    this.lifecycle = new VoiceAudioLifecycle({
      models: options.models,
      preRollMs: VOICE_PRE_ROLL_MS,
      maxUtteranceMs: VOICE_MAX_UTTERANCE_MS,
      fragmentTailMs: VOICE_FRAGMENT_TAIL_MS,
      metrics: scoutVoiceLifecycleMetrics,
      observability: scoutVoiceObservability("voice-lifecycle"),
      now,
      isFollowUpAllowed: (userId) => this.followUp.isAllowed(userId),
      onCandidate: () => {
        scoutVoiceWakeCandidatesTotal.inc();
      },
      onWake: () => {
        scoutVoiceWakeDetectionsTotal.inc();
        options.onWakeAccepted?.();
      },
      onLocalVerification: (evidence) => {
        scoutVoiceLocalVerificationsTotal.inc({
          outcome: evidence.accepted ? "accepted" : "rejected",
        });
        scoutVoiceActivationStageLatencySeconds.observe(
          { stage: "local-verifier" },
          evidence.latencyMs / 1000,
        );
      },
      onLocalVerificationError: () => {
        scoutVoiceLocalVerificationsTotal.inc({ outcome: "error" });
      },
      onAbandoned: (reason) => {
        scoutVoiceTurnsTotal.inc({ outcome: `abandoned-${reason}` });
      },
      onTurn: async (turn) => {
        if (turn.followUp) options.onWakeAccepted?.();
        await this.handleCompletedTurn(turn);
      },
    });
  }

  private observe(
    outcome: VoiceQuestionOutcome,
    activatedAtMs: number,
    firstAudioAtMs: number | undefined,
  ): void {
    scoutVoiceTurnsTotal.inc({ outcome });
    const wakeToReplySeconds =
      firstAudioAtMs === undefined
        ? undefined
        : (firstAudioAtMs - activatedAtMs) / 1000;
    if (wakeToReplySeconds !== undefined) {
      scoutVoiceWakeToReplySeconds.observe(wakeToReplySeconds);
    }
    this.options.onQuestionObserved?.({
      outcome,
      wakeToReplySeconds,
      champion: undefined,
      abilitySlot: undefined,
    });
  }

  private async sendFeedback(
    clip: keyof SpokenFeedbackClips,
    firstAudio: () => void,
    bestEffort = true,
  ): Promise<void> {
    const pcm = this.options.feedbackClips?.[clip];
    if (pcm === undefined) return;
    const create = this.options.createAssistantAudio;
    await (bestEffort
      ? this.output.trySend(create, pcm, firstAudio)
      : this.output.send(create, pcm, firstAudio));
  }

  private async handleAudioFailure(
    stage: "transcription" | "synthesis",
    failure: VoiceAudioFailure,
    speaker: { userId: string; markFirstAudio: () => void },
  ): Promise<void> {
    const cause =
      failure.error instanceof Error
        ? failure.error
        : new Error(`Voice ${stage} ${failure.reason}`);
    if (failure.reason === "aborted") throw cause;
    if (failure.source === "ledger") {
      if (stage === "transcription") {
        scoutVoiceTranscriptVerificationsTotal.inc({ outcome: "quota" });
      }
      logger.warn(`voice ${stage} refused by spend allowance`, {
        guildId: this.options.guildId,
        userId: speaker.userId,
      });
      await this.sendFeedback("retry", speaker.markFirstAudio);
      return;
    }
    recordCloudAudio(stage, false);
    throw cause;
  }

  private async speakText(
    speaker: { userId: string; markFirstAudio: () => void },
    text: string,
    signal: AbortSignal,
    runId?: string,
  ): Promise<boolean> {
    const spoken = await speakHeld({
      ownerId: DiscordAccountIdSchema.parse(speaker.userId),
      credential: this.options.credential,
      runId,
      text,
      signal,
      timeoutMs: this.options.audioRequestTimeoutMs,
      synthesize: this.options.synthesize,
    });
    if (!spoken.ok) {
      await this.handleAudioFailure("synthesis", spoken, speaker);
      return false;
    }
    recordCloudAudio("synthesis", true);
    await this.output.send(
      this.options.createAssistantAudio,
      spoken.pcm,
      speaker.markFirstAudio,
    );
    return true;
  }

  private async deliverCompletion(
    target: Omit<BackgroundCompletionInput, "started">,
    completion: VoiceExploreCompletion,
    signal: AbortSignal,
    runId?: string,
  ): Promise<void> {
    const spoke = this.closed
      ? true
      : await this.speakText(
          target,
          voiceCompletionText(completion),
          signal,
          runId,
        );
    if (spoke && completion.outcome === "succeeded") {
      this.followUp.arm(target.userId, target.usedFollowUp);
    }
    this.observe(
      spoke ? voiceCompletionObservation(completion) : "error",
      target.activatedAtMs,
      target.firstAudioAtMs(),
    );
  }

  private async completeInBackground(
    input: BackgroundCompletionInput,
    controller: AbortController,
  ): Promise<void> {
    try {
      const started = await input.started;
      await this.deliverCompletion(
        input,
        await started.completion,
        controller.signal,
        started.runId,
      );
    } catch (error) {
      if (!controller.signal.aborted) {
        logger.warn("voice Explore answer delivery failed", {
          guildId: this.options.guildId,
          error: error instanceof Error ? error.message : String(error),
        });
        await this.sendFeedback("retry", input.markFirstAudio);
        this.observe("error", input.activatedAtMs, input.firstAudioAtMs());
      }
    } finally {
      this.backgroundAudio.delete(controller);
      this.activeSpeakers.delete(input.userId);
    }
  }

  private async transcribeCommand(
    turn: VoiceTurn,
    transaction: AbortController,
    audio: TurnAudioClock,
  ): Promise<ResolvedVoiceCommand | null> {
    const ownerId = DiscordAccountIdSchema.parse(turn.userId);
    const transcribed = await transcribeHeld({
      ownerId,
      credential: this.options.credential,
      pcm16k: turn.pcm16k,
      signal: transaction.signal,
      timeoutMs: this.options.audioRequestTimeoutMs,
      transcribe: this.options.transcribe,
    });
    if (!transcribed.ok) {
      await this.handleAudioFailure("transcription", transcribed, {
        userId: ownerId,
        markFirstAudio: audio.markFirstAudio,
      });
      this.observe("error", turn.activatedAtMs, audio.firstAudioAtMs());
      return null;
    }
    recordCloudAudio("transcription", true);
    return await this.verifyTranscript(transcribed.transcript, turn, audio);
  }

  private async verifyTranscript(
    transcript: string,
    turn: VoiceTurn,
    audio: TurnAudioClock,
  ): Promise<ResolvedVoiceCommand | null> {
    const resolved = this.followUp.resolveTranscript(
      transcript,
      turn.followUp,
      turn.userId,
    );
    if (resolved === null) {
      this.cloudVerificationLimiter.recordTranscriptRejection();
      scoutVoiceTranscriptVerificationsTotal.inc({ outcome: "rejected" });
      await this.sendFeedback("retry", audio.markFirstAudio, false);
      this.observe(
        "transcript-rejected",
        turn.activatedAtMs,
        audio.firstAudioAtMs(),
      );
      return null;
    }
    scoutVoiceTranscriptVerificationsTotal.inc({ outcome: "accepted" });
    if (resolved.command.length > 0) return resolved;
    await this.sendFeedback("prompt", audio.markFirstAudio, false);
    this.observe("bare-wake", turn.activatedAtMs, audio.firstAudioAtMs());
    return null;
  }

  private async completionBeforeAck(started: Promise<StartedVoiceExplore>) {
    const setTimer = this.options.setTimer ?? setTimeout;
    const ack = new Promise<{ kind: "ack" }>((resolve) => {
      setTimer(() => {
        resolve({ kind: "ack" });
      }, QUICK_ANSWER_MS);
    });
    const completed = async () => {
      const value = await started;
      return {
        kind: "complete" as const,
        runId: value.runId,
        completion: await value.completion,
      };
    };
    return await Promise.race([completed(), ack]);
  }

  private async startSpeakerExplore(userId: string, question: string) {
    const profile = await this.options.resolveUserProfile(userId);
    const value = await (this.options.startExplore ?? startVoiceExplore)({
      userId,
      guildId: this.options.guildId,
      question,
      conversationId: this.conversations.get(userId) ?? null,
      deliverConfirmations: this.options.deliverConfirmations,
      username: profile.username,
      avatar: profile.avatar,
    });
    this.conversations.set(userId, value.conversationId);
    return value;
  }

  private async runExploreCommand(
    turn: VoiceTurn,
    resolved: ResolvedVoiceCommand,
    transaction: AbortController,
    audio: TurnAudioClock,
  ): Promise<void> {
    const target = {
      userId: turn.userId,
      usedFollowUp: resolved.usedFollowUp,
      activatedAtMs: turn.activatedAtMs,
      ...audio,
    };
    if (this.activeSpeakers.has(turn.userId)) {
      await this.speakText(target, BUSY_REPLY, transaction.signal);
      this.observe("busy", turn.activatedAtMs, audio.firstAudioAtMs());
      return;
    }
    this.followUp.consume(turn.userId, resolved.usedFollowUp);
    this.activeSpeakers.add(turn.userId);
    const started = this.startSpeakerExplore(turn.userId, resolved.command);
    const quick = await this.completionBeforeAck(started);
    if (quick.kind === "complete") {
      await this.deliverCompletion(
        target,
        quick.completion,
        transaction.signal,
        quick.runId,
      );
      this.activeSpeakers.delete(turn.userId);
      return;
    }
    await this.speakText(target, LONG_TURN_ACK, transaction.signal);
    const controller = new AbortController();
    this.backgroundAudio.add(controller);
    void this.completeInBackground({ ...target, started }, controller);
  }

  /** One endpointed utterance. Returns after a quick answer or spoken ack. */
  async handleCompletedTurn(turn: VoiceTurn): Promise<void> {
    const rateLimit = this.cloudVerificationLimiter.tryAcquire();
    if (!rateLimit.allowed) {
      scoutVoiceRateLimitedTotal.inc({ reason: rateLimit.reason });
      this.observe("rate-limited", turn.activatedAtMs, undefined);
      return;
    }
    const transaction = new AbortController();
    this.activeTransactions.add(transaction);
    scoutVoiceConcurrentTurns.inc();
    const now = this.options.now ?? Date.now;
    let firstAudioAtMs: number | undefined;
    const markFirstAudio = () => {
      firstAudioAtMs ??= now();
    };
    const audio: TurnAudioClock = {
      firstAudioAtMs: () => firstAudioAtMs,
      markFirstAudio,
    };
    try {
      const resolved = await this.transcribeCommand(turn, transaction, audio);
      if (resolved === null) return;
      await this.runExploreCommand(turn, resolved, transaction, audio);
    } catch (error) {
      if (transaction.signal.aborted) {
        this.observe("interrupted", turn.activatedAtMs, firstAudioAtMs);
        return;
      }
      if (isQuotaExhaustedError(error)) {
        this.cloudVerificationLimiter.recordQuotaExhausted();
        scoutVoiceTranscriptVerificationsTotal.inc({ outcome: "quota" });
      }
      logger.warn("voice question turn failed", {
        guildId: this.options.guildId,
        error: error instanceof Error ? error.message : String(error),
      });
      await this.sendFeedback("retry", markFirstAudio);
      this.activeSpeakers.delete(turn.userId);
      this.observe("error", turn.activatedAtMs, firstAudioAtMs);
    } finally {
      this.activeTransactions.delete(transaction);
      scoutVoiceConcurrentTurns.dec();
    }
  }

  accept(audio: VoiceAudioInput): void {
    this.lifecycle.accept(audio);
  }

  abortActiveTransaction(reason: string): void {
    for (const tx of this.activeTransactions) tx.abort(new Error(reason));
    this.activeTransactions.clear();
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.abortActiveTransaction("Voice assistant session closed");
    for (const c of this.backgroundAudio)
      c.abort(new Error("Voice assistant session closed"));
    this.backgroundAudio.clear();
    this.lifecycle.close();
  }
}
