import type { VoiceAudioInput } from "@shepherdjerred/voice-assistant/types.ts";
import { DiscordOpusDecoder } from "./codecs.ts";
import type { KeywordDetectionEvidence } from "@shepherdjerred/voice-assistant/local-models.ts";
import {
  SpeakerRegistry,
  type SpeakerState,
} from "@shepherdjerred/voice-assistant/speaker-registry.ts";
import {
  VOICE_DTX_GAP_MS,
  VOICE_DTX_TICK_MS,
} from "@shepherdjerred/voice-assistant/constants.ts";
import {
  clearParts,
  concatSamples,
  defaultSilenceTicker,
  endpointEvidence,
  getErrorMessage,
  initialPendingProgress,
  primeVad,
  verificationWindowEnds,
} from "./lifecycle-support.ts";
import { NOOP_VOICE_ATTEMPT_OBSERVER } from "@shepherdjerred/voice-assistant/realtime/attempt.ts";
import type {
  CompletedVoiceTurn,
  PendingVoiceTurn,
  VoiceAudioLifecycleOptions,
  WakeCandidateEvidence,
} from "./audio-lifecycle-types.ts";

const SAMPLE_RATE = 16_000;
/** The phrase verifier scores the last two seconds it is handed. */
const VERIFIER_WINDOW_SAMPLES = SAMPLE_RATE * 2;
const DEFAULT_POST_VERIFICATION_MS = 300;

/**
 * Per-session cascaded local wake/VAD state machine. It never owns a network client.
 *
 * Wake candidates are per speaker: one speaker's unverified candidate never drops, blocks, or
 * resets another speaker's audio or keyword stream, so a stream of false keyword matches from one
 * person cannot deafen the room. A verified wake (or a follow-up) takes the floor: it supersedes
 * every other speaker's unverified candidate and holds the room until its turn is delivered, so
 * there is still only one assistant turn at a time.
 */
export class VoiceAudioLifecycle {
  private readonly options: VoiceAudioLifecycleOptions;
  private readonly speakers: SpeakerRegistry;
  private readonly pendings = new Map<string, PendingVoiceTurn>();
  /** The verified turn that holds the room until it is delivered or abandoned. */
  private floor: PendingVoiceTurn | null = null;
  private transactionRunning = false;
  private closed = false;

  constructor(options: VoiceAudioLifecycleOptions) {
    this.options = options;
    this.speakers = new SpeakerRegistry(
      options.models,
      options.createDecoder ?? (() => new DiscordOpusDecoder()),
      () => options.now?.() ?? Date.now(),
    );
  }

  accept(audio: VoiceAudioInput): void {
    if (this.closed) {
      this.options.onInputDrop?.("closed");
      audio.opus.fill(0);
      return;
    }
    if (this.transactionRunning) {
      this.options.onInputDrop?.("transaction-running");
      audio.opus.fill(0);
      return;
    }
    if (this.floor !== null && this.floor.userId !== audio.userId) {
      this.options.onInputDrop?.("other-speaker");
      audio.opus.fill(0);
      return;
    }
    const speaker = this.speakers.acquire(audio.userId);
    let decoded: Float32Array;
    try {
      decoded = speaker.decoder.decode(audio.opus);
    } catch (error) {
      // Recovery at a network-input boundary: malformed or undecodable Opus wedges the libav
      // context. Destroy this speaker's state so the next packet rebuilds it, and report loudly.
      this.speakers.destroy(audio.userId);
      this.options.onDecodeError?.(error);
      return;
    } finally {
      audio.opus.fill(0);
    }
    if (decoded.length === 0) return;
    const samples = Float32Array.from(decoded);
    decoded.fill(0);
    this.options.onDecoded?.({ userId: audio.userId, pcm16k: samples });
    const pending = this.pendings.get(audio.userId);
    if (pending === undefined) {
      this.speakers.pushRolling(
        speaker,
        samples,
        Math.ceil((this.options.preRollMs / 1000) * SAMPLE_RATE),
      );
      if (
        this.floor === null &&
        this.options.isFollowUpAllowed?.(audio.userId) === true
      ) {
        this.provision(
          audio.userId,
          speaker,
          {
            detector: "sherpa",
            phrase: "follow-up",
            score: null,
            fragmentEndSeconds: null,
          },
          true,
        );
        return;
      }
      speaker.keywordStreamSamples += samples.length;
      const match = speaker.keyword.accept(samples);
      if (match !== null) {
        this.provision(audio.userId, speaker, match);
        // sherpa resets its stream on a match, so its timestamps restart from here.
        speaker.keywordStreamSamples = 0;
      }
      return;
    }
    // Only real packets refresh the DTX clock; injected silence and finishInput padding must not,
    // or a silent stream would keep itself alive.
    pending.lastPacketAtMs = this.options.now?.() ?? Date.now();
    this.acceptPending(pending, samples);
  }

  /** Finalize a bounded non-Discord input source such as the local microphone probe. */
  finishInput(): void {
    if (this.closed || this.transactionRunning) return;
    for (const pending of this.pendings.values()) {
      this.finishPendingInput(pending);
    }
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    for (const pending of this.pendings.values()) {
      this.abandonPending(pending, "closed", "closed");
      this.options.onAbandoned?.("closed");
    }
    this.speakers.clearAll();
  }

  private finishPendingInput(pending: PendingVoiceTurn): void {
    pending.inputEnded = true;
    const lastWindowEnd = pending.verificationWindowEnds.at(-1) ?? 0;
    const missingSamples = lastWindowEnd - pending.sampleCount;
    if (!pending.localVerified && missingSamples > 0) {
      this.acceptPending(pending, new Float32Array(missingSamples));
      return;
    }
    if (!pending.verificationRunning && !pending.localVerified) {
      this.maybeStartVerification(pending);
      return;
    }
    this.maybeFinish(pending, "input-ended");
  }

  private isCurrent(pending: PendingVoiceTurn): boolean {
    return this.pendings.get(pending.userId) === pending;
  }

  /**
   * A verified wake owns the room: every other speaker's unverified candidate is superseded and
   * their per-speaker state reset, since their audio is dropped until this turn is delivered.
   */
  private takeFloor(pending: PendingVoiceTurn): void {
    this.floor = pending;
    for (const other of this.pendings.values()) {
      if (other !== pending)
        this.abandonPending(other, "superseded", "superseded");
    }
    this.speakers.retainOnly(pending.userId);
  }

  /** Release per-speaker state after a turn ends; a floor owner's end reopens the whole room. */
  private releaseSpeakers(pending: PendingVoiceTurn): void {
    if (this.floor === pending) {
      this.floor = null;
      this.speakers.clearAll();
      return;
    }
    this.speakers.destroy(pending.userId);
  }

  private provision(
    userId: string,
    speaker: SpeakerState,
    match: KeywordDetectionEvidence,
    followUp = false,
  ): void {
    const detectedAtMs = this.options.now?.() ?? Date.now();
    const candidate: WakeCandidateEvidence = {
      ...match,
      userId,
      detectedAtMs,
    };
    if (!followUp) this.options.onCandidate?.(candidate);
    // Computed before anything below is allocated or mutated: it throws on a fragment missing
    // from the tail table, and throwing after the VAD exists or the timer is armed would leak
    // both while the speaker has no registered pending turn.
    const windowEnds = followUp
      ? []
      : verificationWindowEnds({
          heldSamples: speaker.rollingSamples,
          keywordStreamSamples: speaker.keywordStreamSamples,
          match,
          fragmentTailMs: this.options.fragmentTailMs,
          verificationDelayMs: this.options.verificationDelayMs,
          offsetsMs: this.options.verificationWindowOffsetsMs,
        });
    const attempt = followUp
      ? NOOP_VOICE_ATTEMPT_OBSERVER.begin()
      : (this.options.beginAttempt?.(candidate) ??
        NOOP_VOICE_ATTEMPT_OBSERVER.begin());
    const vad = this.options.models.createVad();
    const pcm = speaker.rolling;
    const sampleCount = speaker.rollingSamples;
    primeVad(vad, pcm, sampleCount, followUp);
    speaker.rolling = [];
    speaker.rollingSamples = 0;
    const pending: PendingVoiceTurn = {
      ...initialPendingProgress(windowEnds),
      userId,
      candidate,
      attempt,
      vad,
      pcm,
      sampleCount,
      sawSpeech: vad.isSpeechActive(),
      localVerified: followUp,
      // The closure captures its own turn rather than re-reading the pending map, so a stray timer
      // can never time out an unrelated later turn; finishPending's identity check then makes a
      // stale firing a no-op.
      timer: setTimeout(() => {
        this.finishPending(pending, "timeout");
      }, this.options.maxUtteranceMs),
      lastPacketAtMs: detectedAtMs,
      stopSilenceTicker: () => {
        /* replaced below once the pending turn is registered */
      },
      followUp,
    };
    this.pendings.set(userId, pending);
    if (followUp) this.takeFloor(pending);
    const createTicker =
      this.options.createSilenceTicker ?? defaultSilenceTicker;
    pending.stopSilenceTicker = createTicker(() => {
      this.onSilenceTick(pending);
    }, this.options.dtxTickMs ?? VOICE_DTX_TICK_MS);
    // A late sherpa emission can arrive after the first window already closed; score it now
    // rather than waiting for audio the window does not use.
    if (!followUp) this.maybeStartVerification(pending);
  }

  /**
   * DTX endpointing: once no real packet has arrived for the gap threshold, the remote client has
   * stopped its RTP stream, so feed wall-clock silence through the normal pending path. That
   * advances the verification window (a wake whose tail fell into DTX silence still verifies) and
   * the Silero VAD (which needs 0.65 s of actual silence input to complete), exactly as trailing
   * packets would. A rejected verifier still discards the turn, so injection can never create
   * cloud traffic that real speech would not have.
   */
  private onSilenceTick(pending: PendingVoiceTurn): void {
    if (!this.isCurrent(pending) || this.closed) return;
    const nowMs = this.options.now?.() ?? Date.now();
    const gapMs = this.options.dtxGapMs ?? VOICE_DTX_GAP_MS;
    if (nowMs - pending.lastPacketAtMs < gapMs) return;
    const tickMs = this.options.dtxTickMs ?? VOICE_DTX_TICK_MS;
    this.acceptPending(
      pending,
      new Float32Array(Math.ceil((tickMs / 1000) * SAMPLE_RATE)),
      true,
    );
  }

  private acceptPending(
    pending: PendingVoiceTurn,
    samples: Float32Array,
    dtx = false,
  ): void {
    if (!this.isCurrent(pending)) {
      samples.fill(0);
      return;
    }
    pending.pcm.push(samples);
    pending.sampleCount += samples.length;
    if (dtx) pending.dtxSamples += samples.length;
    pending.postCandidateSamples += samples.length;
    if (pending.localVerified && !pending.verificationRunning) {
      pending.postVerificationSamples = pending.postCandidateSamples;
    }
    if (pending.verificationRunning) {
      pending.postVerificationSamples =
        pending.postCandidateSamples - pending.verificationStartedAtSamples;
    }
    pending.vad.accept(samples);
    if (pending.vad.isSpeechActive()) pending.sawSpeech = true;
    if (pending.sawSpeech && pending.vad.hasCompletedSpeech()) {
      pending.vadCompleted = true;
    }
    if (!pending.localVerified && !pending.verificationRunning) {
      this.maybeStartVerification(pending);
    }
    this.maybeFinish(pending, "vad");
  }

  /** Score the next window once the audio it ends on has arrived. */
  private maybeStartVerification(pending: PendingVoiceTurn): void {
    const windowEnd =
      pending.verificationWindowEnds[pending.nextVerificationWindow];
    if (windowEnd === undefined || pending.sampleCount < windowEnd) return;
    this.startVerification(pending, windowEnd);
  }

  private startVerification(
    pending: PendingVoiceTurn,
    windowEnd: number,
  ): void {
    if (!this.isCurrent(pending) || pending.verificationRunning) return;
    pending.verificationRunning = true;
    pending.verificationStartedAtSamples = pending.postCandidateSamples;
    const held = concatSamples(pending.pcm, pending.sampleCount);
    const verificationAudio = held.slice(
      Math.max(0, windowEnd - VERIFIER_WINDOW_SAMPLES),
      windowEnd,
    );
    held.fill(0);
    const startedAtMs = this.options.now?.() ?? Date.now();
    pending.firstVerificationStartedAtMs ??= startedAtMs;
    // `verify` handles its own failures, so this settles for every outcome — including a
    // superseded or closed turn, which reports nothing through the evidence callbacks.
    const settled = this.verify(pending, verificationAudio, startedAtMs);
    this.options.onLocalVerificationScheduled?.(settled);
    void settled;
  }

  private async verify(
    pending: PendingVoiceTurn,
    verificationAudio: Float32Array,
    startedAtMs: number,
  ): Promise<void> {
    try {
      const result =
        await this.options.models.verifyWakePhrase(verificationAudio);
      if (!this.isCurrent(pending) || this.closed) return;
      if (!result.accepted && this.tryNextWindow(pending, result.score)) {
        return;
      }
      const completedAtMs = this.options.now?.() ?? Date.now();
      const decision = {
        accepted: result.accepted,
        score: result.accepted
          ? result.score
          : (pending.bestRejectedScore ?? result.score),
        latencyMs: Math.max(
          0,
          completedAtMs - (pending.firstVerificationStartedAtMs ?? startedAtMs),
        ),
      };
      this.options.onLocalVerification?.({
        ...decision,
        fragment: pending.candidate.phrase,
      });
      pending.attempt.localVerification(decision);
      if (!result.accepted) {
        const pcm16k = concatSamples(pending.pcm, pending.sampleCount);
        this.recordEndpoint(pending, "local-rejected", pcm16k);
        pending.attempt.finish("local-rejected");
        pcm16k.fill(0);
        this.discardPending(pending);
        this.releaseSpeakers(pending);
        return;
      }
      pending.localVerified = true;
      this.takeFloor(pending);
      pending.postVerificationSamples =
        pending.postCandidateSamples - pending.verificationStartedAtSamples;
      this.options.onWake?.();
      this.maybeFinish(pending, pending.inputEnded ? "input-ended" : "vad");
    } catch (error) {
      if (this.isCurrent(pending) && !this.closed) {
        this.options.onLocalVerificationError?.(error);
        const pcm16k = concatSamples(pending.pcm, pending.sampleCount);
        pending.attempt.recordStage(
          `${this.options.observability.stagePrefix}.local_verification`,
          Math.max(0, (this.options.now?.() ?? Date.now()) - startedAtMs),
          {},
          error,
        );
        this.recordEndpoint(pending, "local-verification-error", pcm16k);
        pending.attempt.finish("local-verification-error", error);
        pcm16k.fill(0);
        this.discardPending(pending);
        this.releaseSpeakers(pending);
      }
    } finally {
      verificationAudio.fill(0);
    }
  }

  /** Record a rejected window; true when another window is still to be scored. */
  private tryNextWindow(pending: PendingVoiceTurn, score: number): boolean {
    pending.bestRejectedScore = Math.max(
      pending.bestRejectedScore ?? score,
      score,
    );
    pending.nextVerificationWindow += 1;
    if (
      pending.nextVerificationWindow >= pending.verificationWindowEnds.length
    ) {
      return false;
    }
    // Only a rejected, non-final window frees the verifier; a decided turn keeps
    // `verificationRunning` so post-verification audio stays measured from its start.
    pending.verificationRunning = false;
    this.maybeStartVerification(pending);
    return true;
  }

  private maybeFinish(
    pending: PendingVoiceTurn,
    reason: "vad" | "input-ended",
  ): void {
    if (!this.isCurrent(pending) || !pending.localVerified) return;
    const requiredSamples = Math.ceil(
      ((this.options.postVerificationMs ?? DEFAULT_POST_VERIFICATION_MS) /
        1000) *
        SAMPLE_RATE,
    );
    if (
      pending.inputEnded &&
      pending.postVerificationSamples < requiredSamples
    ) {
      const silence = new Float32Array(
        requiredSamples - pending.postVerificationSamples,
      );
      pending.pcm.push(silence);
      pending.sampleCount += silence.length;
      pending.postCandidateSamples += silence.length;
      pending.postVerificationSamples += silence.length;
      pending.vad.accept(silence);
      if (pending.sawSpeech && pending.vad.hasCompletedSpeech()) {
        pending.vadCompleted = true;
      }
    }
    if (pending.postVerificationSamples < requiredSamples) return;
    if (pending.vadCompleted || pending.inputEnded) {
      this.finishPending(pending, reason);
    }
  }

  private finishPending(
    pending: PendingVoiceTurn,
    reason: "vad" | "timeout" | "input-ended",
  ): void {
    if (!this.isCurrent(pending)) return;
    this.pendings.delete(pending.userId);
    clearTimeout(pending.timer);
    pending.stopSilenceTicker();
    pending.vad.flush();
    pending.vad.close();
    if (!pending.localVerified || !pending.sawSpeech) {
      const abandoned = reason === "timeout" ? "timeout" : "empty";
      const pcm16k = concatSamples(pending.pcm, pending.sampleCount);
      this.recordEndpoint(pending, abandoned, pcm16k);
      pending.attempt.finish(abandoned);
      pcm16k.fill(0);
      clearParts(pending.pcm);
      this.options.onAbandoned?.(abandoned);
      this.releaseSpeakers(pending);
      return;
    }
    const pcm16k = concatSamples(pending.pcm, pending.sampleCount);
    this.recordEndpoint(pending, reason, pcm16k);
    clearParts(pending.pcm);
    const turn: CompletedVoiceTurn = {
      userId: pending.userId,
      pcm16k,
      activatedAtMs: pending.candidate.detectedAtMs,
      attempt: pending.attempt,
      followUp: pending.followUp,
    };
    this.transactionRunning = true;
    this.floor = null;
    this.speakers.clearAll();
    void this.deliver(turn);
  }

  private async deliver(turn: CompletedVoiceTurn): Promise<void> {
    try {
      await this.options.onTurn(turn);
    } catch (error) {
      // Started with `void`, so a rejection here has nowhere to go and becomes
      // an unhandled rejection. Not every onTurn failure is caught by the turn
      // itself: a consumer's session may validate ids and take teardown holds
      // *before* its own try/catch, so those throw straight past it. Count and
      // log it (no user or transcript context, by design) and let the finally
      // below still release the transaction.
      this.options.metrics.turnDeliveryFailures.inc();
      this.options.observability.logger.error("voice turn delivery failed", {
        error: getErrorMessage(error),
      });
      turn.attempt.finish("delivery-error", error);
    } finally {
      turn.pcm16k.fill(0);
      this.transactionRunning = false;
      if (!this.closed) this.speakers.clearAll();
    }
  }

  private discardPending(pending: PendingVoiceTurn): void {
    if (this.isCurrent(pending)) this.pendings.delete(pending.userId);
    if (this.floor === pending) this.floor = null;
    clearTimeout(pending.timer);
    pending.stopSilenceTicker();
    pending.vad.close();
    clearParts(pending.pcm);
  }

  private abandonPending(
    pending: PendingVoiceTurn,
    endpointReason: string,
    outcome: string,
  ): void {
    const pcm16k = concatSamples(pending.pcm, pending.sampleCount);
    this.recordEndpoint(pending, endpointReason, pcm16k);
    pending.attempt.finish(outcome);
    pcm16k.fill(0);
    this.discardPending(pending);
  }

  private recordEndpoint(
    pending: PendingVoiceTurn,
    reason: string,
    pcm16k: Float32Array,
  ): void {
    const evidence = endpointEvidence(pending, reason, pcm16k);
    pending.attempt.endpoint(evidence);
    this.options.onEndpoint?.(evidence);
  }
}
