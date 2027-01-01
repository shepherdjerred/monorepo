import type { SessionMeta } from "@shepherdjerred/iris-protocol/sessions";
import type { ModelMessage } from "ai";
import { wrapHarnessMeter } from "#src/brain/context-format.ts";
import {
  formatMidTurnXlWarning,
  summarizeStepsUsage,
  type MultiStepUsageSummary,
  type StepUsageSample,
} from "#src/brain/context-pricing.ts";
import {
  checkMidTurnContextEdit,
  syncMidTurnContextToDisk,
} from "#src/brain/context-manager.ts";
import { invalidateIrisBillingSummaryCache } from "#src/brain/gateway-billing.ts";
import { describeRunFailure } from "#src/brain/run-failure.ts";
import type { RunHandle } from "#src/brain/runner-helpers.ts";
import { splitTurnForSteers } from "#src/brain/runner-steer.ts";
import type { IrisDaemonConfig } from "#src/config/paths.ts";
import type { FileSqliteSessionStore } from "#src/store/session-store.ts";

export type RunCompletedMetadata = {
  readonly modelId: string;
  readonly provider?: string;
  readonly reasoningEffort?: string;
  readonly inputTokens?: number;
  readonly cachedInputTokens?: number;
  readonly cacheWriteTokens?: number;
  readonly outputTokens?: number;
  readonly reasoningTokens?: number;
  readonly costUsd?: number;
  readonly billingMode?: "api" | "subscription";
  readonly xlSurcharge?: boolean;
  readonly durationMs: number;
  readonly contextEditedByModel?: boolean;
  readonly compacted?: boolean;
};

export async function emitRunCompletedEvent(input: {
  readonly store: FileSqliteSessionStore;
  readonly sessionId: string;
  readonly run: RunHandle;
  readonly metadata: RunCompletedMetadata;
  readonly followUpPending?: boolean;
}): Promise<void> {
  invalidateIrisBillingSummaryCache();
  await input.store.appendEvent({
    seq: input.store.nextSeq(input.sessionId),
    eventId: `evt-${crypto.randomUUID().slice(0, 8)}`,
    sessionId: input.sessionId,
    streamId: input.run.streamId,
    timestamp: new Date().toISOString(),
    type: "run_completed",
    messageId: input.run.messageId,
    metadata: input.metadata,
    ...(input.followUpPending === true ? { followUpPending: true } : {}),
  });
}

/** Why a run ended when the daemon stopped; startup recovery writes the same. */
export const DAEMON_RESTARTED = "daemon_restarted";

export async function emitRunFailedEvent(input: {
  readonly store: FileSqliteSessionStore;
  readonly sessionId: string;
  readonly run: RunHandle;
  readonly error: unknown;
  readonly modelId: string;
}): Promise<void> {
  invalidateIrisBillingSummaryCache();
  const base = {
    seq: input.store.nextSeq(input.sessionId),
    eventId: `evt-${crypto.randomUUID().slice(0, 8)}`,
    sessionId: input.sessionId,
    streamId: input.run.streamId,
    timestamp: new Date().toISOString(),
    messageId: input.run.messageId,
  };
  const { signal } = input.run.controller;
  await input.store.appendEvent(
    signal.aborted
      ? {
          ...base,
          type: "run_aborted",
          reason:
            signal.reason === DAEMON_RESTARTED ? DAEMON_RESTARTED : "user_stop",
        }
      : {
          ...base,
          type: "run_error",
          errorText: describeRunFailure(input.error, input.modelId),
        },
  );
}

type StepUsageLike = {
  readonly inputTokens?: number | undefined;
  readonly outputTokens?: number | undefined;
  readonly inputTokenDetails?:
    | {
        readonly cacheReadTokens?: number | undefined;
        readonly cacheWriteTokens?: number | undefined;
      }
    | undefined;
  readonly outputTokenDetails?:
    | { readonly reasoningTokens?: number | undefined }
    | undefined;
};

type StepResultLike = {
  readonly usage: StepUsageLike;
  readonly toolCalls?: readonly {
    readonly toolName: string;
    readonly providerExecuted?: boolean | undefined;
  }[];
};

function toStepUsageSample(step: StepResultLike): StepUsageSample {
  let webSearchRequests = 0;
  for (const call of step.toolCalls ?? []) {
    if (
      call.providerExecuted === true &&
      call.toolName.toLowerCase().includes("search")
    ) {
      webSearchRequests += 1;
    }
  }
  return {
    inputTokens: step.usage.inputTokens ?? 0,
    cachedInputTokens: step.usage.inputTokenDetails?.cacheReadTokens ?? 0,
    cacheWriteTokens: step.usage.inputTokenDetails?.cacheWriteTokens ?? 0,
    outputTokens: step.usage.outputTokens ?? 0,
    reasoningTokens: step.usage.outputTokenDetails?.reasoningTokens ?? 0,
    webSearchRequests,
  };
}

export function extractMultiStepUsageSummary(
  modelId: string,
  steps: readonly StepResultLike[],
  fallbackUsage: StepUsageLike,
): MultiStepUsageSummary {
  const samples =
    steps.length > 0
      ? steps.map((step) => toStepUsageSample(step))
      : [toStepUsageSample({ usage: fallbackUsage })];
  return summarizeStepsUsage(modelId, samples);
}

export function createTurnStepPreparer(input: {
  readonly config: IrisDaemonConfig;
  readonly store: FileSqliteSessionStore;
  readonly sessionId: string;
  readonly sessionDir: string;
  readonly contextPath: string;
  readonly modelId: string;
  readonly run: RunHandle;
  readonly initialHash: string;
  readonly initialEditedByModel: boolean;
  readonly onBeforeSteerSplit: () => Promise<void>;
  readonly onAfterSteerSplit: () => void;
}) {
  let lastContextHash = input.initialHash;
  let contextEditedByModel = input.initialEditedByModel;
  let warnedMidTurnXl = false;

  return {
    wasEditedByModel: () => contextEditedByModel,
    prepareStep: async (step: {
      readonly messages: ModelMessage[];
      readonly stepNumber: number;
      readonly steps: readonly {
        readonly usage: { readonly inputTokens?: number | undefined };
      }[];
    }) => {
      let nextMessages = step.messages;
      let changed = false;

      const editCheck = await checkMidTurnContextEdit({
        config: input.config,
        sessionDir: input.sessionDir,
        lastWrittenHash: lastContextHash,
        modelId: input.modelId,
      });
      if (editCheck.edited && editCheck.modelMessages !== undefined) {
        lastContextHash = editCheck.nextHash;
        contextEditedByModel = true;
        warnedMidTurnXl = false;
        nextMessages = editCheck.modelMessages;
        changed = true;
      } else if (editCheck.validationError !== undefined) {
        lastContextHash = editCheck.nextHash;
        nextMessages = [
          ...nextMessages,
          {
            role: "user",
            content: wrapHarnessMeter(editCheck.validationError),
          },
        ];
        changed = true;
      } else if (step.stepNumber > 0 && step.messages.length > 0) {
        lastContextHash = await syncMidTurnContextToDisk({
          sessionDir: input.sessionDir,
          messages: step.messages,
        });
      }

      const prevInput = step.steps.at(-1)?.usage.inputTokens ?? 0;
      if (!warnedMidTurnXl && prevInput > 0) {
        const xlWarn = formatMidTurnXlWarning({
          modelId: input.modelId,
          stepNumber: step.stepNumber,
          stepInputTokens: prevInput,
          contextPath: input.contextPath,
        });
        if (xlWarn !== null) {
          warnedMidTurnXl = true;
          nextMessages = [
            ...nextMessages,
            { role: "user", content: wrapHarnessMeter(xlWarn) },
          ];
          changed = true;
        }
      }

      if (input.run.steeringQueue.length > 0) {
        const steers = input.run.steeringQueue.splice(0);
        const steerModelMessage = await splitTurnForSteers({
          config: input.config,
          store: input.store,
          sessionId: input.sessionId,
          sessionDir: input.sessionDir,
          modelId: input.modelId,
          run: input.run,
          steers,
          onBeforeSplit: input.onBeforeSteerSplit,
          onAfterSplit: input.onAfterSteerSplit,
        });
        nextMessages = [...nextMessages, steerModelMessage];
        changed = true;
      }

      return changed ? { messages: nextMessages } : undefined;
    },
  };
}

export function buildRunCompletedMetadata(input: {
  readonly modelId: string;
  readonly provider: string;
  readonly effectiveEffort?: string | undefined;
  readonly inputTokens: number;
  readonly cachedInputTokens: number;
  readonly cacheWriteTokens: number;
  readonly outputTokens: number;
  readonly reasoningTokens: number;
  readonly costUsd: number;
  readonly xlSurcharge: boolean;
  readonly durationMs: number;
  readonly contextEditedByModel: boolean;
  readonly compacted: boolean;
}): RunCompletedMetadata {
  return {
    modelId: input.modelId,
    provider: input.provider,
    ...(input.effectiveEffort === undefined
      ? {}
      : { reasoningEffort: input.effectiveEffort }),
    inputTokens: input.inputTokens,
    cachedInputTokens: input.cachedInputTokens,
    ...(input.cacheWriteTokens > 0
      ? { cacheWriteTokens: input.cacheWriteTokens }
      : {}),
    outputTokens: input.outputTokens,
    ...(input.reasoningTokens > 0
      ? { reasoningTokens: input.reasoningTokens }
      : {}),
    costUsd: input.costUsd,
    billingMode: "api",
    ...(input.xlSurcharge ? { xlSurcharge: true } : {}),
    durationMs: input.durationMs,
    ...(input.contextEditedByModel ? { contextEditedByModel: true } : {}),
    ...(input.compacted ? { compacted: true } : {}),
  };
}

export async function emitAssistantTurnStart(input: {
  readonly store: FileSqliteSessionStore;
  readonly session: SessionMeta;
  readonly parentUserMessageId: string;
  readonly modelId: string;
}): Promise<RunHandle> {
  const streamId = `run-${crypto.randomUUID().slice(0, 10)}`;
  const messageId = `msg-${crypto.randomUUID().slice(0, 10)}`;
  const now = new Date().toISOString();
  const seq = input.store.nextSeq(input.session.id);
  await input.store.appendEvent({
    seq,
    eventId: `evt-${crypto.randomUUID().slice(0, 8)}`,
    sessionId: input.session.id,
    streamId,
    timestamp: now,
    type: "message_created",
    message: {
      id: messageId,
      localKey: messageId,
      sessionId: input.session.id,
      parentMessageId: input.parentUserMessageId,
      role: "assistant",
      source: "web",
      status: "streaming",
      createdAt: now,
      updatedAt: now,
      seq,
      parts: [],
      metadata: { modelId: input.modelId },
    },
  });
  await input.store.appendEvent({
    seq: input.store.nextSeq(input.session.id),
    eventId: `evt-${crypto.randomUUID().slice(0, 8)}`,
    sessionId: input.session.id,
    streamId,
    timestamp: new Date().toISOString(),
    type: "run_started",
    messageId,
    modelId: input.modelId,
  });
  await input.store.saveSessionMeta({
    ...input.session,
    activeStreamId: streamId,
    updatedAt: now,
  });
  return {
    streamId,
    messageId,
    producedMessageIds: [messageId],
    controller: new AbortController(),
    steeringQueue: [],
  };
}
