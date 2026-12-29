import { resolveActiveBranch } from "@shepherdjerred/iris-protocol/branch";
import type { SessionMeta } from "@shepherdjerred/iris-protocol/sessions";
import { IrisUiStreamExtractor } from "@shepherdjerred/iris-ui/stream-extractor";
import {
  mergeProviderOptions,
  type LlmRuntime,
} from "@shepherdjerred/llm-runtime";
import { stepCountIs, streamText } from "ai";
import {
  launchTopicAutoTitle,
  type AutoTitleRequest,
} from "#src/brain/auto-title.ts";
import {
  prepareContextForTurn,
  recordTurnMeterAndContext,
} from "#src/brain/context-manager.ts";
import {
  runDelegatedAsk,
  type DelegateAskInput,
  type DelegateAskResult,
} from "#src/brain/delegate-runner.ts";
import { InteractiveCoordinator } from "#src/brain/interactive/interactive-coordinator.ts";
import { buildIrisSystemPrompt } from "#src/brain/prompt-builder.ts";
import {
  buildTurnProviderConfig,
  createIrisLlmRuntime,
} from "#src/brain/provider-options.ts";
import {
  resolveSessionDelegateOpts,
  resolveTurnMaxSteps,
} from "#src/brain/research/research-config.ts";
import {
  buildProviderWebTools,
  createSessionRuntimeTools,
} from "#src/brain/runtime-tools.ts";
import { runFixtureAssistantTurn } from "#src/brain/fixture-turn.ts";
import {
  consumeAssistantStream,
  emitExtractedChunks,
  type QueuedSteerEntry,
  type RunHandle,
} from "#src/brain/runner-helpers.ts";
import {
  appendSteerFollowUpMessage,
  cancelRunSteer,
  enqueueRunSteer,
} from "#src/brain/runner-steer.ts";
import {
  buildRunCompletedMetadata,
  createTurnStepPreparer,
  emitAssistantTurnStart,
  emitRunCompletedEvent,
  emitRunFailedEvent,
  extractMultiStepUsageSummary,
} from "#src/brain/turn-step.ts";
import type { IrisDaemonConfig } from "#src/config/paths.ts";
import type { ExecutionTarget } from "#src/node/seatbelt-target.ts";
import type { FileSqliteSessionStore } from "#src/store/session-store.ts";

export class FreeHandGatewayRunner {
  private readonly config: IrisDaemonConfig;
  private readonly store: FileSqliteSessionStore;
  private readonly target: ExecutionTarget;
  private readonly activeRuns = new Map<string, RunHandle>();
  private llmRuntime: LlmRuntime | null = null;
  readonly interactive = new InteractiveCoordinator();

  constructor(options: {
    readonly config: IrisDaemonConfig;
    readonly store: FileSqliteSessionStore;
    readonly target: ExecutionTarget;
  }) {
    this.config = options.config;
    this.store = options.store;
    this.target = options.target;
  }

  private getRuntime(): LlmRuntime {
    this.llmRuntime ??= createIrisLlmRuntime(this.config);
    return this.llmRuntime;
  }

  getActiveStreamId(sessionId: string): string | null {
    return this.activeRuns.get(sessionId)?.streamId ?? null;
  }

  getActiveRunInfo(
    sessionId: string,
  ): { readonly streamId: string; readonly messageId: string } | null {
    const active = this.activeRuns.get(sessionId);
    if (active === undefined || active.controller.signal.aborted) return null;
    return { streamId: active.streamId, messageId: active.messageId };
  }

  getQueuedSteers(
    sessionId: string,
  ): readonly { readonly id: string; readonly text: string }[] {
    const active = this.activeRuns.get(sessionId);
    if (active === undefined || active.controller.signal.aborted) return [];
    return active.steeringQueue.map(({ id, text }) => ({ id, text }));
  }

  enqueueSteer(sessionId: string, entry: QueuedSteerEntry): Promise<boolean> {
    void this.interactive.cancelSession(this.store, sessionId, "steer");
    const active = this.activeRuns.get(sessionId);
    return enqueueRunSteer(this.store, sessionId, active, entry);
  }

  cancelSteer(sessionId: string, steerId: string): Promise<boolean> {
    const active = this.activeRuns.get(sessionId);
    return cancelRunSteer(this.store, sessionId, active, steerId);
  }

  stopRun(sessionId: string, expectedStreamId: string): boolean {
    const active = this.activeRuns.get(sessionId);
    if (active === undefined || active.streamId !== expectedStreamId) {
      return false;
    }
    void this.interactive.cancelSession(this.store, sessionId, "user_stop");
    active.controller.abort("user_stop");
    return true;
  }

  abortSession(sessionId: string): void {
    void this.interactive.cancelSession(
      this.store,
      sessionId,
      "session_deleted",
    );
    const active = this.activeRuns.get(sessionId);
    if (active !== undefined) {
      active.controller.abort("session_deleted");
      this.activeRuns.delete(sessionId);
    }
  }

  scheduleAutoTitle(input: AutoTitleRequest): void {
    launchTopicAutoTitle({
      ...input,
      config: this.config,
      store: this.store,
      getRuntime: () => this.getRuntime(),
    });
  }

  runDelegated(input: DelegateAskInput): Promise<DelegateAskResult> {
    const extra = resolveSessionDelegateOpts(this.store, input, () =>
      this.getActiveStreamId(input.sessionId),
    );
    return runDelegatedAsk({
      config: this.config,
      target: this.target,
      getRuntime: () => this.getRuntime(),
      input: { ...input, ...extra },
    });
  }

  async startAssistantTurn(input: {
    readonly session: SessionMeta;
    readonly parentUserMessageId: string;
    readonly modelId: string;
  }): Promise<{ readonly streamId: string; readonly messageId: string }> {
    const existing = this.activeRuns.get(input.session.id);
    if (existing !== undefined) {
      existing.controller.abort("superseded");
    }

    const run = await emitAssistantTurnStart({
      store: this.store,
      session: input.session,
      parentUserMessageId: input.parentUserMessageId,
      modelId: input.modelId,
    });
    this.activeRuns.set(input.session.id, run);
    void this.executeRun(input.session, run, input.modelId);
    return { streamId: run.streamId, messageId: run.messageId };
  }

  private async executeRun(
    session: SessionMeta,
    run: RunHandle,
    modelId: string,
  ): Promise<void> {
    const startedAt = Date.now();
    try {
      if (this.config.fixtureMode) {
        await runFixtureAssistantTurn(this.store, session, run, modelId);
        return;
      }
      await this.runLiveTurn(session, run, modelId, startedAt);
    } catch (error) {
      await emitRunFailedEvent({
        store: this.store,
        sessionId: session.id,
        run,
        error,
      });
    } finally {
      await this.finalizeRun(session.id, run, modelId);
    }
  }

  private async finalizeRun(
    sessionId: string,
    run: RunHandle,
    modelId: string,
  ): Promise<void> {
    if (this.activeRuns.get(sessionId)?.streamId !== run.streamId) return;
    void this.interactive.cancelSession(this.store, sessionId, "run_finalized");
    const pendingSteers =
      !run.controller.signal.aborted && run.steeringQueue.length > 0
        ? run.steeringQueue.splice(0)
        : [];
    this.activeRuns.delete(sessionId);
    const latestSession = this.store.getSession(sessionId);
    if (latestSession !== null) {
      await this.store.saveSessionMeta({
        ...latestSession,
        activeStreamId: null,
      });
    }
    if (latestSession !== null && pendingSteers.length > 0) {
      const userMsgId = await appendSteerFollowUpMessage({
        store: this.store,
        session: latestSession,
        parentAssistantId: run.messageId,
        steers: pendingSteers,
      });
      await this.startAssistantTurn({
        session: latestSession,
        parentUserMessageId: userMsgId,
        modelId,
      });
    }
  }

  private async runLiveTurn(
    session: SessionMeta,
    run: RunHandle,
    modelId: string,
    startedAt: number,
  ): Promise<void> {
    const llm = this.getRuntime();
    const sessionDir = this.store.getSessionDir(session.id);
    const { messages } = await this.store.loadSessionState(session.id);
    const branchMessages = resolveActiveBranch(messages)
      .map((entry) => entry.message)
      .filter((msg) => msg.id !== run.messageId);

    const prepared = await prepareContextForTurn({
      config: this.config,
      sessionDir,
      branchMessages,
      modelId,
      llm,
    });
    let extractor = new IrisUiStreamExtractor();
    const stepPreparer = createTurnStepPreparer({
      config: this.config,
      store: this.store,
      sessionId: session.id,
      sessionDir,
      contextPath: prepared.contextPath,
      modelId,
      run,
      initialHash: prepared.writtenHash,
      initialEditedByModel: prepared.editedByModel,
      onBeforeSteerSplit: async () => {
        await emitExtractedChunks(
          this.store,
          session.id,
          run,
          extractor.flush(),
        );
      },
      onAfterSteerSplit: () => {
        extractor = new IrisUiStreamExtractor();
      },
    });

    const systemPrompt = await buildIrisSystemPrompt({
      config: this.config,
      store: this.store,
      session,
      contextPath: prepared.contextPath,
    });

    const providerConfig = buildTurnProviderConfig({
      modelId,
      sessionId: session.id,
      sessionKind: session.kind,
      reasoningEffort: session.reasoningEffort,
      webSearchEnabled: true,
    });
    const tools = {
      ...createSessionRuntimeTools({
        config: this.config,
        session,
        streamId: run.streamId,
        getMessageId: () => run.messageId,
        signal: run.controller.signal,
        store: this.store,
        target: this.target,
        interactive: this.interactive,
      }),
      ...buildProviderWebTools({ llm, modelId, providerConfig }),
    };

    const baseCallOpts = llm.callOptions({
      workload: session.kind === "home" ? "iris.home" : "iris.topic",
      model: modelId,
      ...(providerConfig.promptCacheKey === undefined
        ? {}
        : { promptCacheKey: providerConfig.promptCacheKey }),
    });
    const mergedProviderOptions = mergeProviderOptions(
      baseCallOpts.providerOptions,
      providerConfig.providerOptions,
    );

    const result = streamText({
      model: llm.languageModel(modelId, ["tools"]),
      instructions: systemPrompt,
      messages: prepared.modelMessages,
      tools,
      stopWhen: stepCountIs(
        resolveTurnMaxSteps(this.config.maxSteps, session.researchMode),
      ),
      abortSignal: run.controller.signal,
      prepareStep: stepPreparer.prepareStep,
      ...baseCallOpts,
      ...(mergedProviderOptions === undefined
        ? {}
        : { providerOptions: mergedProviderOptions }),
    });

    await consumeAssistantStream({
      store: this.store,
      sessionId: session.id,
      run,
      getExtractor: () => extractor,
      stream: result.stream,
    });
    await emitExtractedChunks(this.store, session.id, run, extractor.flush());
    const [steps, fallbackUsage] = await Promise.all([
      result.steps,
      result.usage,
    ]);
    const durationMs = Date.now() - startedAt;
    const summary = extractMultiStepUsageSummary(modelId, steps, fallbackUsage);

    const latestState = await this.store.loadSessionState(session.id);
    const producedSet = new Set(run.producedMessageIds);
    const turnMessages = latestState.messages.filter((m) =>
      producedSet.has(m.id),
    );
    const finalMsg = latestState.messages.find((m) => m.id === run.messageId);
    const { costUsd, xlSurcharge } = await recordTurnMeterAndContext({
      sessionDir,
      assistantMessage: finalMsg,
      turnMessages,
      modelId,
      inputTokens: summary.totalInputTokens,
      peakInputTokens: summary.maxStepInputTokens,
      cachedInputTokens: summary.totalCachedInputTokens,
      cacheWriteTokens: summary.totalCacheWriteTokens,
      outputTokens: summary.totalOutputTokens,
      costUsdOverride: summary.costUsd,
      xlSurchargeOverride: summary.xlSurcharge,
      durationMs,
    });

    const runMetadata = buildRunCompletedMetadata({
      modelId,
      provider: providerConfig.provider,
      effectiveEffort: providerConfig.effectiveEffort,
      inputTokens: summary.totalInputTokens,
      cachedInputTokens: summary.totalCachedInputTokens,
      cacheWriteTokens: summary.totalCacheWriteTokens,
      outputTokens: summary.totalOutputTokens,
      reasoningTokens: summary.totalReasoningTokens,
      costUsd,
      xlSurcharge,
      durationMs,
      contextEditedByModel: stepPreparer.wasEditedByModel(),
      compacted: prepared.compacted,
    });
    await emitRunCompletedEvent({
      store: this.store,
      sessionId: session.id,
      run,
      metadata: runMetadata,
      followUpPending:
        !run.controller.signal.aborted && run.steeringQueue.length > 0,
    });
  }
}
