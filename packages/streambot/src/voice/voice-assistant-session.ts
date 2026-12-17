import * as Sentry from "@sentry/bun";
import type { Config } from "@shepherdjerred/streambot/config/schema.ts";
import { PlaybackCommandService } from "@shepherdjerred/streambot/commands/playback-command-service.ts";
import type { PlaybackCommandServiceDeps } from "@shepherdjerred/streambot/commands/playback-command-types.ts";
import type { StreamerLike } from "@shepherdjerred/streambot/streamer/streamer-types.ts";
import { UserIdSchema } from "@shepherdjerred/streambot/types/ids.ts";
import { getErrorMessage } from "@shepherdjerred/streambot/util/errors.ts";
import { logger } from "@shepherdjerred/streambot/util/logger.ts";
import {
  CloudVerificationRateLimiter,
  isQuotaExhaustedError,
  VoiceAudioLifecycle,
  type DiscordOpusDecoder,
  type LocalVoiceModels,
  type RealtimeCommandTurnResult,
  type SpokenFeedbackClips,
} from "@shepherdjerred/voice-assistant";
import type { LlmRuntime } from "@shepherdjerred/llm-runtime";
import {
  runRealtimeVoiceTurn,
  speakClip,
} from "@shepherdjerred/streambot/voice/realtime-voice.ts";
import type { VoiceDecisionsRuntimeFetch } from "@shepherdjerred/streambot/voice/voice-command-router.ts";
import { streambotVoiceLifecycleDeps } from "@shepherdjerred/streambot/voice/local-voice.ts";
import type { RealtimeTransportLayer } from "@openai/agents/realtime";
import {
  voiceActivationStageLatencySeconds,
  voiceCloudVerificationRateLimitsTotal,
  voiceDecodeErrorsTotal,
  voiceLocalVerificationsTotal,
  voiceTranscriptVerificationsTotal,
  voiceTurnsTotal,
  voiceWakeCandidatesTotal,
  voiceWakeDetectionsTotal,
} from "@shepherdjerred/streambot/observability/metrics.ts";
import {
  voiceDtxDurationSeconds,
  voiceEndpointOutcomesTotal,
  voiceInputDropsTotal,
  voiceUtteranceDurationSeconds,
  voiceWakeScore,
} from "@shepherdjerred/streambot/observability/voice-diagnostic-metrics.ts";
import {
  NOOP_VOICE_ATTEMPT_OBSERVER,
  type VoiceAttemptHandle,
} from "@shepherdjerred/voice-assistant/realtime/attempt.ts";
import type {
  VoiceCaptureManager,
  VoiceDebugCaptureStatus,
  VoiceDebugStartResult,
  VoiceDebugStopResult,
  VoiceSessionIdentity,
} from "@shepherdjerred/streambot/voice/capture-manager.ts";
import { VoiceSessionTelemetry } from "@shepherdjerred/streambot/observability/voice-session.ts";

const log = logger.child("voice-assistant");
const FOLLOW_UP_WINDOW_MS = 15_000;

export type VoiceAssistantSessionOptions = {
  readonly config: Config;
  readonly models: LocalVoiceModels;
  readonly streamer: StreamerLike;
  readonly guildId?: string;
  readonly channelId?: string;
  readonly commands: PlaybackCommandServiceDeps;
  readonly commandsForUser?: (
    userId: string,
  ) => PlaybackCommandServiceDeps | Promise<PlaybackCommandServiceDeps>;
  readonly afterTurn?: (userId: string) => void;
  readonly peerUserbotIds?: ReadonlySet<string>;
  readonly announce: (message: string) => Promise<void>;
  readonly holdTeardown: () => () => void;
  /** Local pre-rendered feedback; absent in probes/tests, which keep the silent behavior. */
  readonly feedbackClips?: SpokenFeedbackClips;
  readonly createRealtimeTransport?: () => RealtimeTransportLayer;
  readonly decisionsFetch?: VoiceDecisionsRuntimeFetch | undefined;
  readonly decisionsRuntime?: LlmRuntime | undefined;
  readonly createDecoder?: () => Pick<DiscordOpusDecoder, "decode" | "close">;
  readonly captureManager?: VoiceCaptureManager;
};

/** Owns all local and remote voice state for one pooled Streambot playback session. */
export class VoiceAssistantSession {
  private readonly lifecycle: VoiceAudioLifecycle;
  private readonly cloudVerificationLimiter =
    new CloudVerificationRateLimiter();
  private activeTransaction: AbortController | null = null;
  private identity: VoiceSessionIdentity;
  private telemetry: VoiceSessionTelemetry;
  private readonly captureManager: VoiceCaptureManager | undefined;
  private readonly streamer: StreamerLike;
  private followUpUserId: string | null = null;
  private followUpUntilMs = 0;
  private followUpCount = 0;

  constructor(options: VoiceAssistantSessionOptions) {
    this.identity = {
      guildId: options.guildId ?? "offline-guild",
      channelId: options.channelId ?? "offline-channel",
      sessionId: crypto.randomUUID(),
    };
    this.telemetry = new VoiceSessionTelemetry(this.identity);
    this.captureManager = options.captureManager;
    this.streamer = options.streamer;
    const service = new PlaybackCommandService(options.commands);
    this.lifecycle = new VoiceAudioLifecycle({
      ...streambotVoiceLifecycleDeps(),
      models: options.models,
      preRollMs: options.config.voice.preRollMs,
      maxUtteranceMs: options.config.voice.maxUtteranceMs,
      onCandidate: () => {
        voiceWakeCandidatesTotal.inc();
      },
      beginAttempt: (candidate): VoiceAttemptHandle =>
        options.captureManager?.begin({
          guildId: this.identity.guildId,
          channelId: this.identity.channelId,
          sessionId: this.identity.sessionId,
          ...candidate,
        }) ?? NOOP_VOICE_ATTEMPT_OBSERVER.begin(),
      onWake: () => {
        voiceWakeDetectionsTotal.inc();
      },
      onLocalVerification: (evidence) => {
        voiceLocalVerificationsTotal.inc({
          outcome: evidence.accepted ? "accepted" : "rejected",
        });
        // sherpa's streaming KWS exposes no confidence, so the phrase verifier's score is the
        // only per-candidate score the pipeline has; label it with the fragment that fired.
        voiceWakeScore.observe({ fragment: evidence.fragment }, evidence.score);
        voiceActivationStageLatencySeconds.observe(
          { stage: "local-verifier" },
          evidence.latencyMs / 1000,
        );
      },
      onLocalVerificationError: () => {
        voiceLocalVerificationsTotal.inc({ outcome: "error" });
      },
      onDecodeError: (error) => {
        voiceDecodeErrorsTotal.inc();
        log.error("speaker opus decode failed; speaker state rebuilt", {
          error: getErrorMessage(error),
        });
      },
      onDecoded: ({ userId, pcm16k }) => {
        this.telemetry.decoded(pcm16k.length);
        options.captureManager?.acceptDecoded(this.identity, userId, pcm16k);
      },
      onInputDrop: (reason) => {
        voiceInputDropsTotal.inc({ reason });
      },
      onEndpoint: ({ reason, sampleCount, dtxSamples }) => {
        voiceEndpointOutcomesTotal.inc({ reason });
        voiceUtteranceDurationSeconds.observe(
          { outcome: reason },
          sampleCount / 16_000,
        );
        voiceDtxDurationSeconds.observe(dtxSamples / 16_000);
      },
      onAbandoned: (reason) => {
        voiceTurnsTotal.inc({ outcome: `abandoned-${reason}` });
      },
      onTurn: async (turn) => {
        const turnService =
          options.commandsForUser === undefined
            ? service
            : new PlaybackCommandService(
                await options.commandsForUser(turn.userId),
              );
        await turn.attempt.run(async () => {
          await this.runVoiceTurn(options, turn, turnService);
        });
      },
      ...(options.createDecoder === undefined
        ? {}
        : { createDecoder: options.createDecoder }),
      isFollowUpAllowed: (userId) =>
        this.followUpUserId === userId &&
        this.followUpCount < 2 &&
        Date.now() < this.followUpUntilMs,
    });
    // Peer userbots (other in-house bots sharing the channel) are real user accounts whose
    // audio would otherwise reach the wake detector and could trigger commands attributed to
    // their IDs. Zero-and-drop preserves the erase-everything invariant.
    const peerUserbotIds = new Set<string>([
      ...options.config.discord.peerUserbotIds,
      ...(options.peerUserbotIds ?? []),
    ]);
    options.streamer.setVoiceAudioListener((audio) => {
      if (peerUserbotIds.has(audio.userId)) {
        audio.opus.fill(0);
        return;
      }
      this.lifecycle.accept(audio);
    });
    options.streamer.setVoiceReceiveObserver(this.telemetry.receiveObserver);
  }

  startDebugCapture(durationSeconds: number): VoiceDebugStartResult {
    return (
      this.captureManager?.startDebug(this.identity, durationSeconds) ?? {
        outcome: "disabled",
      }
    );
  }

  stopDebugCapture(): VoiceDebugStopResult {
    return this.captureManager?.stopDebug(this.identity) ?? { outcome: "none" };
  }

  debugCaptureStatus(): VoiceDebugCaptureStatus | null {
    return this.captureManager?.debugStatus(this.identity) ?? null;
  }

  /** Rebind active-only telemetry and debug capture ownership after Discord moves the session. */
  moveChannel(channelId: string): void {
    const previousIdentity = this.identity;
    this.captureManager?.closeSession(previousIdentity);
    this.telemetry.close();
    this.identity = {
      guildId: previousIdentity.guildId,
      channelId,
      sessionId: previousIdentity.sessionId,
    };
    this.telemetry = new VoiceSessionTelemetry(this.identity);
    this.streamer.setVoiceReceiveObserver(this.telemetry.receiveObserver);
  }

  /**
   * Cancel the in-flight turn. The transaction's `finally` releases its teardown hold, so a
   * session whose voice connection died cannot stay registered past the reconnect window.
   */
  abortActiveTransaction(reason: string): void {
    this.activeTransaction?.abort(new Error(reason));
    this.activeTransaction = null;
  }

  close(): void {
    this.clearFollowUp();
    this.abortActiveTransaction("Voice assistant session closed");
    this.lifecycle.close();
    this.captureManager?.closeSession(this.identity);
    this.streamer.setVoiceReceiveObserver(null);
    this.telemetry.close();
  }

  private async runVoiceTurn(
    options: VoiceAssistantSessionOptions,
    turn: Parameters<
      ConstructorParameters<typeof VoiceAudioLifecycle>[0]["onTurn"]
    >[0],
    turnService: PlaybackCommandService,
  ): Promise<void> {
    this.telemetry.turnStarted();
    try {
      const consumedFollowUpCount = turn.followUp ? this.followUpCount : 0;
      if (turn.followUp) {
        this.clearFollowUp();
      }
      const rateLimit = this.cloudVerificationLimiter.tryAcquire();
      if (!rateLimit.allowed) {
        await this.handleRateLimitedTurn(
          options,
          turn.attempt,
          rateLimit.reason,
        );
        return;
      }
      await this.executeVoiceTurnTransaction({
        options,
        turn,
        turnService,
        consumedFollowUpCount,
      });
    } finally {
      this.telemetry.turnFinished();
      options.afterTurn?.(turn.userId);
    }
  }

  private async handleRateLimitedTurn(
    options: VoiceAssistantSessionOptions,
    attempt: VoiceAttemptHandle,
    reason: string,
  ): Promise<void> {
    voiceCloudVerificationRateLimitsTotal.inc({ reason });
    voiceTurnsTotal.inc({ outcome: "cloud-rate-limited" });
    attempt.cloudOutcome(`rate-limited-${reason}`);
    // The quota reason stays silent because its public announcement has already
    // explained the pause. Other bounded backoffs get one local retry prompt.
    if (reason !== "quota" && options.feedbackClips !== undefined) {
      const release = options.holdTeardown();
      try {
        await speakClip(options.streamer, options.feedbackClips.retry, attempt);
      } finally {
        release();
      }
    }
    attempt.finish("cloud-rate-limited");
  }

  private async executeVoiceTurnTransaction(input: {
    options: VoiceAssistantSessionOptions;
    turn: Parameters<
      ConstructorParameters<typeof VoiceAudioLifecycle>[0]["onTurn"]
    >[0];
    turnService: PlaybackCommandService;
    consumedFollowUpCount: number;
  }): Promise<void> {
    const { options, turn, turnService, consumedFollowUpCount } = input;
    const userId = UserIdSchema.parse(turn.userId);
    const release = options.holdTeardown();
    const transaction = new AbortController();
    this.activeTransaction = transaction;
    try {
      const result = await runRealtimeVoiceTurn(options.config.voice, {
        ...turn,
        userId,
        service: turnService,
        streamer: options.streamer,
        signal: transaction.signal,
        telemetry: this.telemetry,
        decisionsFetch: options.decisionsFetch,
        decisionsRuntime: options.decisionsRuntime,
        ...(options.feedbackClips === undefined
          ? {}
          : { feedbackClips: options.feedbackClips }),
        ...(options.createRealtimeTransport === undefined
          ? {}
          : { createTransport: options.createRealtimeTransport }),
        wakeRequired: !turn.followUp,
      });
      if (!result.wakeVerified) {
        this.cloudVerificationLimiter.recordTranscriptRejection();
      }
      this.updateFollowUp(
        turn.userId,
        turn.followUp,
        result,
        consumedFollowUpCount,
      );
      turn.attempt.finish(voiceTurnOutcome(result));
    } catch (error) {
      await this.handleVoiceTurnError(
        options,
        turn.attempt,
        transaction,
        error,
      );
    } finally {
      if (this.activeTransaction === transaction) {
        this.activeTransaction = null;
      }
      release();
    }
  }

  private async handleVoiceTurnError(
    options: VoiceAssistantSessionOptions,
    attempt: VoiceAttemptHandle,
    transaction: AbortController,
    error: unknown,
  ): Promise<void> {
    if (transaction.signal.aborted) {
      attempt.cloudOutcome("interrupted");
      attempt.finish("interrupted");
      return;
    }
    if (isQuotaExhaustedError(error)) {
      const alreadyAnnounced = this.cloudVerificationLimiter.isQuotaExhausted();
      this.cloudVerificationLimiter.recordQuotaExhausted();
      voiceTranscriptVerificationsTotal.inc({ outcome: "quota" });
      attempt.cloudOutcome("quota");
      attempt.finish("quota", error);
      log.warn("voice cloud verification is out of quota", {
        error: getErrorMessage(error),
        captureId: attempt.captureId,
      });
      if (!alreadyAnnounced) {
        await options.announce(
          "⚠️ Streambot's voice budget for this period is used up, so voice commands are paused until it resets. Playback and slash commands are unaffected.",
        );
      }
      return;
    }
    attempt.cloudOutcome("error");
    attempt.finish("error", error);
    Sentry.captureException(error);
    log.warn("voice command transaction failed", {
      error: getErrorMessage(error),
      captureId: attempt.captureId,
    });
    await options.announce(
      "⚠️ Streambot couldn't process that voice command. Playback is still healthy; try “Hey Streambot” again.",
    );
  }

  private clearFollowUp(): void {
    this.followUpUserId = null;
    this.followUpUntilMs = 0;
    this.followUpCount = 0;
  }

  private updateFollowUp(
    userId: string,
    followUp: boolean,
    result: RealtimeCommandTurnResult,
    consumedFollowUpCount = this.followUpCount,
  ): void {
    const shouldArmFollowUp =
      result.wakeVerified &&
      result.normalizedCommand !== "" &&
      !result.mutated &&
      result.clarificationRequested === true;
    if (shouldArmFollowUp) {
      const usedFollowUps = followUp ? consumedFollowUpCount + 1 : 0;
      if (usedFollowUps < 2) {
        this.followUpUserId = userId;
        this.followUpUntilMs = Date.now() + FOLLOW_UP_WINDOW_MS;
        this.followUpCount = usedFollowUps;
      } else {
        this.clearFollowUp();
      }
    } else if (followUp || result.mutated) {
      this.clearFollowUp();
    }
  }
}

function voiceTurnOutcome(result: RealtimeCommandTurnResult) {
  if (!result.wakeVerified) return "transcript-rejected" as const;
  if (result.normalizedCommand === "") return "bare-wake" as const;
  return result.mutated ? ("command" as const) : ("no-command" as const);
}
