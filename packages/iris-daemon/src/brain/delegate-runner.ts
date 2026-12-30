import type { ResearchWorkerState } from "@shepherdjerred/iris-protocol/interactive";
import { getModel } from "@shepherdjerred/llm-models";
import {
  mergeProviderOptions,
  type LlmRuntime,
} from "@shepherdjerred/llm-runtime";
import { generateText, stepCountIs } from "ai";
import { buildTurnProviderConfig } from "#src/brain/provider-options.ts";
import {
  countStepSources,
  createWorkerTracker,
  prevalidateOutFile,
  resolveFinalOutputText,
  type WorkerTracker,
} from "#src/brain/research/worker-lifecycle.ts";
import {
  buildProviderWebTools,
  createDelegateRuntimeTools,
} from "#src/brain/runtime-tools.ts";
import type { IrisDaemonConfig } from "#src/config/paths.ts";
import type { ExecutionTarget } from "#src/node/seatbelt-target.ts";

const MAX_DELEGATE_DEPTH = 2;
const DEFAULT_DELEGATE_INSTRUCTIONS =
  "You are a focused headless Iris sub-agent on jobs. Prefer the sandboxed `python` (`uv`) or `typescript` (`bun`) tools over complex shell pipelines; use `bash` for quick CLI calls. Use native web search/fetch tools when verifying live facts, and cite exact primary URLs and dates. Return a concise, verified final answer.";

const ZERO_COUNTS = {
  steps: 0,
  inputTokens: 0,
  outputTokens: 0,
} as const;

let activeHeartbeatRuns = 0;
const autonomousToolCallIds = new Set<string>();

export function isAutonomousHeartbeatCall(toolCallId?: string): boolean {
  if (toolCallId !== undefined && autonomousToolCallIds.has(toolCallId)) {
    return true;
  }
  return toolCallId === undefined && activeHeartbeatRuns > 0;
}

export type DelegateAskInput = {
  readonly sessionId: string;
  readonly sessionDir?: string;
  readonly prompt: string;
  readonly modelId?: string;
  readonly maxSteps: number;
  readonly depth: number;
  readonly workload?: string;
  readonly instructions?: string;
  readonly outFile?: string;
  readonly label?: string;
  readonly webSearch?: boolean;
  readonly onWorkerProgress?: (
    worker: ResearchWorkerState,
  ) => Promise<void> | void;
};

export type DelegateAskResult = {
  readonly ok: boolean;
  readonly text: string;
  readonly modelId: string;
  readonly steps: number;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly error?: string;
};

type DelegateCounts = {
  readonly steps: number;
  readonly inputTokens: number;
  readonly outputTokens: number;
};

function trackHeartbeatToolCall(callId: string, phase: "start" | "end"): void {
  if (phase === "start") autonomousToolCallIds.add(callId);
  else autonomousToolCallIds.delete(callId);
}

function buildErrorResult(
  modelId: string,
  error: string,
  counts: DelegateCounts = ZERO_COUNTS,
): DelegateAskResult {
  return {
    ok: false,
    text: "",
    modelId,
    steps: counts.steps,
    inputTokens: counts.inputTokens,
    outputTokens: counts.outputTokens,
    error,
  };
}

function generateFixtureText(input: DelegateAskInput): string {
  if (input.workload === "iris.heartbeat") {
    return input.prompt.includes("FIXTURE_NOTIFY")
      ? "Fixture alert: check your calendar in 20 minutes."
      : "[SILENT]";
  }
  return `[fixture delegate depth=${String(input.depth + 1)}]: ${input.prompt}`;
}

async function finalizeWorkerOutcome(options: {
  readonly sessionDir: string | undefined;
  readonly outFile: string | undefined;
  readonly modelId: string;
  readonly rawText: string;
  readonly tracker: WorkerTracker;
}): Promise<DelegateAskResult> {
  const { sessionDir, outFile, modelId, rawText, tracker } = options;
  const text = await resolveFinalOutputText({
    sessionDir,
    outFile,
    rawText,
    sourcesCount: tracker.counts.sourcesCount,
  });
  await tracker.emit("done", { finishedAt: new Date().toISOString() });
  return {
    ok: true,
    text,
    modelId,
    steps: tracker.counts.steps,
    inputTokens: tracker.counts.inputTokens,
    outputTokens: tracker.counts.outputTokens,
  };
}

async function failWorkerOutcome(
  modelId: string,
  tracker: WorkerTracker,
  error: unknown,
): Promise<DelegateAskResult> {
  const message =
    error instanceof Error ? error.message : "Delegated sub-agent failed";
  await tracker.emit("error", {
    finishedAt: new Date().toISOString(),
    error: message,
  });
  return buildErrorResult(modelId, message, tracker.counts);
}

async function executeFixtureDelegate(options: {
  readonly input: DelegateAskInput;
  readonly modelId: string;
  readonly outFile: string | undefined;
  readonly tracker: WorkerTracker;
}): Promise<DelegateAskResult> {
  const { input, modelId, outFile, tracker } = options;
  try {
    const rawText = generateFixtureText(input);
    tracker.counts.steps = 1;
    tracker.counts.inputTokens = 10;
    tracker.counts.outputTokens = 10;
    return await finalizeWorkerOutcome({
      sessionDir: input.sessionDir,
      outFile,
      modelId,
      rawText,
      tracker,
    });
  } catch (error) {
    return failWorkerOutcome(modelId, tracker, error);
  }
}

async function executeLiveDelegate(options: {
  readonly target: ExecutionTarget;
  readonly getRuntime: () => LlmRuntime;
  readonly input: DelegateAskInput;
  readonly modelId: string;
  readonly outFile: string | undefined;
  readonly tracker: WorkerTracker;
}): Promise<DelegateAskResult> {
  const { target, input, modelId, outFile, tracker } = options;
  const isHeartbeat = input.workload === "iris.heartbeat";
  if (isHeartbeat) activeHeartbeatRuns += 1;
  try {
    const llm = options.getRuntime();
    const webSearchEnabled = input.webSearch !== false;
    const providerConfig = buildTurnProviderConfig({
      modelId,
      sessionId: input.sessionId,
      reasoningEffort: "auto",
      webSearchEnabled,
    });
    const tools = {
      ...createDelegateRuntimeTools({
        sessionId: input.sessionId,
        ...(input.sessionDir === undefined
          ? {}
          : { sessionDir: input.sessionDir }),
        target,
        delegateDepth: input.depth + 1,
        ...(isHeartbeat ? { onToolCallLifecycle: trackHeartbeatToolCall } : {}),
      }),
      ...(webSearchEnabled
        ? buildProviderWebTools({ llm, modelId, providerConfig })
        : {}),
    };
    const baseCallOpts = llm.callOptions({
      workload: input.workload ?? "iris.delegate",
      model: modelId,
      ...(providerConfig.promptCacheKey === undefined
        ? {}
        : { promptCacheKey: providerConfig.promptCacheKey }),
    });
    const mergedProviderOptions = mergeProviderOptions(
      baseCallOpts.providerOptions,
      providerConfig.providerOptions,
    );

    const result = await generateText({
      model: llm.languageModel(modelId, ["tools"]),
      instructions: input.instructions ?? DEFAULT_DELEGATE_INSTRUCTIONS,
      prompt: input.prompt,
      tools,
      stopWhen: stepCountIs(Math.min(60, Math.max(1, input.maxSteps))),
      onStepEnd: async (step) => {
        tracker.counts.steps += 1;
        tracker.counts.sourcesCount += countStepSources(step);
        tracker.counts.inputTokens += step.usage.inputTokens ?? 0;
        tracker.counts.outputTokens += step.usage.outputTokens ?? 0;
        await tracker.emit("running");
      },
      ...baseCallOpts,
      ...(mergedProviderOptions === undefined
        ? {}
        : { providerOptions: mergedProviderOptions }),
    });

    tracker.counts.steps = result.steps.length;
    tracker.counts.inputTokens =
      result.usage.inputTokens ?? tracker.counts.inputTokens;
    tracker.counts.outputTokens =
      result.usage.outputTokens ?? tracker.counts.outputTokens;

    return await finalizeWorkerOutcome({
      sessionDir: input.sessionDir,
      outFile,
      modelId,
      rawText: result.text,
      tracker,
    });
  } catch (error) {
    return await failWorkerOutcome(modelId, tracker, error);
  } finally {
    if (isHeartbeat) activeHeartbeatRuns = Math.max(0, activeHeartbeatRuns - 1);
  }
}

/**
 * Runs a bounded headless FreeHand sub-agent inside the same Seatbelt sandbox
 * without exposing LLM Gateway credentials to bash.
 */
export async function runDelegatedAsk(options: {
  readonly config: IrisDaemonConfig;
  readonly target: ExecutionTarget;
  readonly getRuntime: () => LlmRuntime;
  readonly input: DelegateAskInput;
}): Promise<DelegateAskResult> {
  const { config, target, input } = options;
  const modelId = input.modelId ?? config.defaultFastModel;

  if (input.depth >= MAX_DELEGATE_DEPTH) {
    return buildErrorResult(
      modelId,
      `Delegate depth limit (${String(MAX_DELEGATE_DEPTH)}) exceeded`,
    );
  }

  const outFileCheck = await prevalidateOutFile(
    input.sessionDir,
    input.outFile,
  );
  if (!outFileCheck.ok) {
    return buildErrorResult(modelId, outFileCheck.error);
  }

  if (!config.fixtureMode && getModel(modelId) === undefined) {
    return buildErrorResult(modelId, `Unknown model: ${modelId}`);
  }

  const tracker = createWorkerTracker({
    label: input.label,
    prompt: input.prompt,
    modelId,
    outFile: outFileCheck.normalizedOutFile,
    onWorkerProgress: input.onWorkerProgress,
  });
  await tracker.emit("running");

  if (config.fixtureMode) {
    return executeFixtureDelegate({
      input,
      modelId,
      outFile: outFileCheck.normalizedOutFile,
      tracker,
    });
  }
  return executeLiveDelegate({
    target,
    getRuntime: options.getRuntime,
    input,
    modelId,
    outFile: outFileCheck.normalizedOutFile,
    tracker,
  });
}
