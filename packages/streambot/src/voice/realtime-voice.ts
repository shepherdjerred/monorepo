import type { RealtimeTransportLayer } from "@openai/agents/realtime";
import type { LlmRuntime } from "@shepherdjerred/llm-runtime";
import {
  buildRealtimeSessionConfig as buildVoiceAssistantSessionConfig,
  runRealtimeCommandTurn as runVoiceAssistantCommandTurn,
  synthesizeVoiceAnswer,
  verifyWakeTranscript as verifyVoiceAssistantWakeTranscript,
  PacedAssistantSender,
  type AssistantAudioSink,
  type AssistantAudioTransport,
  type RealtimeCommandTurnResult,
  type RealtimeTurnOptions,
  type RealtimeVerifiedCommandRouter,
  type SpokenFeedbackClips,
  type VerifiedWakeTranscript,
} from "@shepherdjerred/voice-assistant";
import type { Config } from "@shepherdjerred/streambot/config/schema.ts";
import {
  VOICE_ASSISTANT_VOICE,
  VOICE_INSTRUCTIONS,
  VOICE_REALTIME_MODEL,
  VOICE_WAKE_PREFIXES,
  VOICE_WAKE_TRANSCRIPT_TOLERANCE,
} from "@shepherdjerred/streambot/voice/constants.ts";
import type { PlaybackCommandService } from "@shepherdjerred/streambot/commands/playback-command-service.ts";
import type { StreamerLike } from "@shepherdjerred/streambot/streamer/streamer-types.ts";
import type { UserId } from "@shepherdjerred/streambot/types/ids.ts";
import {
  STREAMBOT_VOICE_STAGE_PREFIX,
  streambotRealtimeTurnMetrics,
  streambotVoiceObservability,
  streambotVoiceReplyMetrics,
} from "@shepherdjerred/streambot/observability/voice-metrics-ports.ts";
import type { VoiceAttemptHandle } from "@shepherdjerred/voice-assistant/realtime/attempt.ts";
import type { VoiceSessionTelemetry } from "@shepherdjerred/streambot/observability/voice-session.ts";
import {
  createStreambotVoiceCommandRouter,
  type VoiceReplySynthesizer,
} from "@shepherdjerred/streambot/voice/voice-command-router.ts";
import {
  getOrCreateVoiceDecisionsRuntime,
  type VoiceDecisionsRuntimeFetch,
} from "@shepherdjerred/streambot/voice/decisions-runtime.ts";
import {
  resolveVoiceOpenAiAccess,
  voiceAudioEndpoint,
  voiceRealtimeConnection,
} from "@shepherdjerred/streambot/voice/openai-access.ts";
import {
  bindPlaybackVoiceCommandPort,
  createStreambotVoiceTools,
  type VoiceCommandPort,
} from "@shepherdjerred/streambot/voice/voice-tools.ts";

/**
 * Streambot's production binding of the shared Realtime command turn: the hey-streambot wake
 * prefixes, playback instructions and tools, pinned model/voice identifiers, and the existing
 * prom-client metric and span-prefix ports. The turn mechanics live in
 * `@shepherdjerred/voice-assistant`.
 */

export type RealtimeVoiceTurnInput = {
  readonly pcm16k: Float32Array;
  readonly activatedAtMs: number;
  readonly userId: UserId;
  readonly service: PlaybackCommandService;
  readonly streamer: StreamerLike;
  /** Local pre-rendered feedback; when absent, rejected and bare wakes stay silent (probes/tests). */
  readonly feedbackClips?: SpokenFeedbackClips;
  readonly signal?: AbortSignal;
  /** Test seam; production omits this and gets the official server WebSocket transport. */
  readonly createTransport?: () => RealtimeTransportLayer;
  readonly attempt?: VoiceAttemptHandle;
  readonly telemetry?: VoiceSessionTelemetry;
  readonly wakeRequired?: boolean;
  readonly routeVerifiedCommand?: RealtimeVerifiedCommandRouter | undefined;
  readonly decisionsRuntime?: LlmRuntime | undefined;
  readonly decisionsFetch?: VoiceDecisionsRuntimeFetch | undefined;
  readonly decisionsRouterEnabled?: boolean | undefined;
  readonly synthesizeReply?: VoiceReplySynthesizer | undefined;
};

export type RealtimeCommandTurnInput = {
  readonly pcm16k: Float32Array;
  readonly activatedAtMs: number;
  readonly commands: VoiceCommandPort;
  readonly assistantAudio: AssistantAudioSink;
  /** Local pre-rendered feedback; when absent, rejected and bare wakes stay silent (probes/tests). */
  readonly feedbackClips?: SpokenFeedbackClips;
  readonly signal?: AbortSignal;
  /** Test seam; production omits this and gets the official server WebSocket transport. */
  readonly createTransport?: () => RealtimeTransportLayer;
  /** No-op in local probes/corpus evaluation. */
  readonly attempt?: VoiceAttemptHandle;
  readonly wakeRequired?: boolean;
  readonly routeVerifiedCommand?: RealtimeVerifiedCommandRouter | undefined;
  readonly decisionsRuntime?: LlmRuntime | undefined;
  readonly decisionsFetch?: VoiceDecisionsRuntimeFetch | undefined;
  readonly synthesizeReply?: VoiceReplySynthesizer | undefined;
};

function clarificationVersionOf(commands: VoiceCommandPort): number {
  return commands.clarificationVersion?.() ?? 0;
}

function buildDecisionsRouter(
  config: Config["voice"],
  commands: VoiceCommandPort,
  options: {
    readonly decisionsRuntime?: LlmRuntime | undefined;
    readonly decisionsFetch?: VoiceDecisionsRuntimeFetch | undefined;
    readonly synthesizeReply?: VoiceReplySynthesizer | undefined;
  },
): RealtimeVerifiedCommandRouter | undefined {
  const access = resolveVoiceOpenAiAccess(config);
  if (access === undefined) return undefined;
  const runtime =
    options.decisionsRuntime ??
    getOrCreateVoiceDecisionsRuntime({
      access,
      fetch: options.decisionsFetch,
    });
  const synthesizeReply: VoiceReplySynthesizer =
    options.synthesizeReply ??
    ((text, signal) =>
      synthesizeVoiceAnswer({
        ...voiceAudioEndpoint(access),
        text,
        signal,
      }));
  return createStreambotVoiceCommandRouter({
    commands,
    runtime,
    synthesizeReply,
  });
}

function resolveCommandTurnRouter(
  config: Config["voice"],
  input: RealtimeCommandTurnInput,
): RealtimeVerifiedCommandRouter | undefined {
  if (input.routeVerifiedCommand !== undefined) {
    return input.routeVerifiedCommand;
  }
  return input.decisionsRuntime === undefined &&
    input.decisionsFetch === undefined
    ? undefined
    : buildDecisionsRouter(config, input.commands, input);
}

async function resolveVoiceTurnRouter(
  config: Config["voice"],
  input: RealtimeVoiceTurnInput,
  commands: VoiceCommandPort,
): Promise<RealtimeVerifiedCommandRouter | undefined> {
  if (input.routeVerifiedCommand !== undefined) {
    return input.routeVerifiedCommand;
  }
  const enabled =
    input.decisionsRouterEnabled ??
    (input.service.hasVoiceDecisionsRouterGate()
      ? await input.service.isVoiceDecisionsRouterEnabled(input.userId)
      : input.decisionsRuntime !== undefined ||
        input.decisionsFetch !== undefined);
  return enabled ? buildDecisionsRouter(config, commands, input) : undefined;
}

/** The streambot-specific turn options for one wake, bound to a user/session command port. */
export function streambotRealtimeTurnOptions(
  config: Config["voice"],
  commands: VoiceCommandPort,
  routeVerifiedCommand?: RealtimeVerifiedCommandRouter,
): RealtimeTurnOptions {
  const connection = voiceRealtimeConnection(
    resolveVoiceOpenAiAccess(config),
    VOICE_REALTIME_MODEL,
  );
  return {
    apiKey: connection.apiKey,
    ...(connection.url === undefined ? {} : { url: connection.url }),
    model: VOICE_REALTIME_MODEL,
    assistantVoice: VOICE_ASSISTANT_VOICE,
    agentName: "Streambot",
    instructions: VOICE_INSTRUCTIONS,
    transactionTimeoutMs: config.transactionTimeoutMs,
    wakePrefixes: VOICE_WAKE_PREFIXES,
    wakeTranscriptTolerance: VOICE_WAKE_TRANSCRIPT_TOLERANCE,
    tools: ({ mutationGate, signal, attempt }) =>
      createStreambotVoiceTools(commands, mutationGate, signal, attempt),
    ...(routeVerifiedCommand === undefined ? {} : { routeVerifiedCommand }),
    metrics: streambotRealtimeTurnMetrics,
    observability: streambotVoiceObservability("voice-realtime"),
  };
}

export function buildRealtimeSessionConfig() {
  return buildVoiceAssistantSessionConfig({
    assistantVoice: VOICE_ASSISTANT_VOICE,
  });
}

/** Final wake gate against streambot's wake-prefix variants and near-miss tolerance. */
export function verifyWakeTranscript(
  transcript: string,
): VerifiedWakeTranscript | null {
  return verifyVoiceAssistantWakeTranscript(
    transcript,
    VOICE_WAKE_PREFIXES,
    VOICE_WAKE_TRANSCRIPT_TOLERANCE,
  );
}

/**
 * Shared fresh, audio-only Realtime WebSocket turn for production and local probes.
 *
 * `clarificationRequested` is streambot-specific (the shared package has no concept of it): a
 * clarification tool bumps `commands.clarificationVersion()`, and this wrapper snapshots that
 * counter before and after the turn to detect whether one fired, augmenting the package's result.
 */
export async function runRealtimeCommandTurn(
  config: Config["voice"],
  input: RealtimeCommandTurnInput,
): Promise<RealtimeCommandTurnResult> {
  const clarificationVersion = clarificationVersionOf(input.commands);
  const routeVerifiedCommand = resolveCommandTurnRouter(config, input);
  const result = await runVoiceAssistantCommandTurn(
    streambotRealtimeTurnOptions(config, input.commands, routeVerifiedCommand),
    {
      pcm16k: input.pcm16k,
      activatedAtMs: input.activatedAtMs,
      assistantAudio: input.assistantAudio,
      ...(input.feedbackClips === undefined
        ? {}
        : { feedbackClips: input.feedbackClips }),
      ...(input.signal === undefined ? {} : { signal: input.signal }),
      ...(input.createTransport === undefined
        ? {}
        : { createTransport: input.createTransport }),
      ...(input.attempt === undefined ? {} : { attempt: input.attempt }),
      ...(input.wakeRequired === undefined
        ? {}
        : { wakeRequired: input.wakeRequired }),
    },
  );
  return {
    ...result,
    clarificationRequested:
      clarificationVersionOf(input.commands) > clarificationVersion,
  };
}

/** Production wrapper: trusted Discord user binding plus paced normal-voice reply audio. */
export async function runRealtimeVoiceTurn(
  config: Config["voice"],
  input: RealtimeVoiceTurnInput,
): Promise<RealtimeCommandTurnResult> {
  const commands = bindPlaybackVoiceCommandPort(
    input.service,
    input.userId,
    input.attempt,
  );
  const routeVerifiedCommand = await resolveVoiceTurnRouter(
    config,
    input,
    commands,
  );
  return await runRealtimeCommandTurn(config, {
    pcm16k: input.pcm16k,
    activatedAtMs: input.activatedAtMs,
    commands,
    routeVerifiedCommand,
    ...(input.synthesizeReply === undefined
      ? {}
      : { synthesizeReply: input.synthesizeReply }),
    assistantAudio: new PacedAssistantSender(input.streamer, {
      stagePrefix: STREAMBOT_VOICE_STAGE_PREFIX,
      metrics: streambotVoiceReplyMetrics,
      ...(input.attempt === undefined ? {} : { attempt: input.attempt }),
      ...(input.telemetry === undefined ? {} : { duck: input.telemetry }),
    }),
    ...(input.attempt === undefined ? {} : { attempt: input.attempt }),
    ...(input.feedbackClips === undefined
      ? {}
      : { feedbackClips: input.feedbackClips }),
    ...(input.signal === undefined ? {} : { signal: input.signal }),
    ...(input.createTransport === undefined
      ? {}
      : { createTransport: input.createTransport }),
    ...(input.wakeRequired === undefined
      ? {}
      : { wakeRequired: input.wakeRequired }),
  });
}

/** Speak one local clip over normal voice with the standard paced sender and duck handling. */
export async function speakClip(
  transport: AssistantAudioTransport,
  clip: Uint8Array,
  attempt?: VoiceAttemptHandle,
): Promise<void> {
  const sender = new PacedAssistantSender(transport, {
    stagePrefix: STREAMBOT_VOICE_STAGE_PREFIX,
    metrics: streambotVoiceReplyMetrics,
    ...(attempt === undefined ? {} : { attempt }),
  });
  sender.enqueue(clip);
  await sender.finish();
}
