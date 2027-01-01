import {
  costForTextUsage,
  getModel,
  resolvePricing,
} from "@shepherdjerred/llm-models";

const DEFAULT_SYSTEM_OVERHEAD_TOKENS = 14_000;

export function estimateProjectedInputTokens(
  estimatedTokens: number,
  meta: {
    readonly lastInputTokens: number;
    readonly lastEstimatedTokens: number;
  },
): number {
  const inferredOverhead =
    meta.lastInputTokens > meta.lastEstimatedTokens
      ? Math.min(
          48_000,
          Math.max(8000, meta.lastInputTokens - meta.lastEstimatedTokens),
        )
      : DEFAULT_SYSTEM_OVERHEAD_TOKENS;
  return estimatedTokens + inferredOverhead;
}

export type ModelContextLimits = {
  readonly contextWindow: number;
  readonly xlThresholdTokens: number | null;
  readonly xlInputMultiplier: number | null;
  readonly xlOutputMultiplier: number | null;
  readonly warnAtTokens: number;
  readonly autoCompactAtTokens: number;
};

export function getModelContextLimits(modelId: string): ModelContextLimits {
  const model = getModel(modelId);
  const contextWindow = model?.contextWindow ?? 200_000;
  const pricing = model === undefined ? undefined : resolvePricing(model);
  const surcharge =
    pricing?.modality === "text" ? pricing.longContextSurcharge : undefined;
  const xlThresholdTokens = surcharge?.thresholdInputTokens ?? null;
  return {
    contextWindow,
    xlThresholdTokens,
    xlInputMultiplier: surcharge?.inputMultiplier ?? null,
    xlOutputMultiplier: surcharge?.outputMultiplier ?? null,
    warnAtTokens:
      xlThresholdTokens === null
        ? Math.floor(contextWindow * 0.75)
        : Math.floor(xlThresholdTokens * 0.72),
    autoCompactAtTokens:
      xlThresholdTokens === null
        ? Math.floor(contextWindow * 0.88)
        : Math.floor(xlThresholdTokens * 0.88),
  };
}

export function isXlSurchargeTriggered(
  modelId: string,
  inputTokens: number,
): boolean {
  const limits = getModelContextLimits(modelId);
  return (
    limits.xlThresholdTokens !== null && inputTokens > limits.xlThresholdTokens
  );
}

export function computeTurnCostUsd(input: {
  readonly modelId: string;
  readonly inputTokens: number;
  readonly cachedInputTokens: number;
  readonly cacheWriteTokens?: number;
  readonly outputTokens: number;
  readonly webSearchRequests?: number;
}): number {
  const model = getModel(input.modelId);
  if (model?.pricing.modality !== "text") return 0;
  const cacheWriteTokens = input.cacheWriteTokens ?? 0;
  const serverToolRequests =
    input.webSearchRequests !== undefined && input.webSearchRequests > 0
      ? { webSearch: input.webSearchRequests }
      : undefined;
  const cost =
    model.provider === "anthropic"
      ? costForTextUsage(input.modelId, {
          inputTokens: Math.max(
            0,
            input.inputTokens - input.cachedInputTokens - cacheWriteTokens,
          ),
          cacheReadTokens: input.cachedInputTokens,
          cacheWriteTokens,
          outputTokens: input.outputTokens,
          ...(serverToolRequests === undefined ? {} : { serverToolRequests }),
        })
      : costForTextUsage(input.modelId, {
          inputTokens: Math.max(0, input.inputTokens - cacheWriteTokens),
          cachedInputTokens: Math.min(
            input.cachedInputTokens,
            Math.max(0, input.inputTokens - cacheWriteTokens),
          ),
          cacheWriteTokens,
          outputTokens: input.outputTokens,
          ...(serverToolRequests === undefined ? {} : { serverToolRequests }),
        });
  return Number((cost ?? 0).toFixed(6));
}

export type StepUsageSample = {
  readonly inputTokens: number;
  readonly cachedInputTokens: number;
  readonly cacheWriteTokens: number;
  readonly outputTokens: number;
  readonly reasoningTokens: number;
  readonly webSearchRequests: number;
};

export type MultiStepUsageSummary = {
  readonly totalInputTokens: number;
  readonly totalCachedInputTokens: number;
  readonly totalCacheWriteTokens: number;
  readonly totalOutputTokens: number;
  readonly totalReasoningTokens: number;
  readonly maxStepInputTokens: number;
  readonly totalWebSearchRequests: number;
  readonly costUsd: number;
  readonly xlSurcharge: boolean;
};

export function summarizeStepsUsage(
  modelId: string,
  steps: readonly StepUsageSample[],
): MultiStepUsageSummary {
  let totalInputTokens = 0;
  let totalCachedInputTokens = 0;
  let totalCacheWriteTokens = 0;
  let totalOutputTokens = 0;
  let totalReasoningTokens = 0;
  let maxStepInputTokens = 0;
  let totalWebSearchRequests = 0;
  let costUsd = 0;
  let xlSurcharge = false;

  for (const step of steps) {
    totalInputTokens += step.inputTokens;
    totalCachedInputTokens += step.cachedInputTokens;
    totalCacheWriteTokens += step.cacheWriteTokens;
    totalOutputTokens += step.outputTokens;
    totalReasoningTokens += step.reasoningTokens;
    maxStepInputTokens = Math.max(maxStepInputTokens, step.inputTokens);
    totalWebSearchRequests += step.webSearchRequests;
    costUsd += computeTurnCostUsd({
      modelId,
      inputTokens: step.inputTokens,
      cachedInputTokens: step.cachedInputTokens,
      cacheWriteTokens: step.cacheWriteTokens,
      outputTokens: step.outputTokens,
      webSearchRequests: step.webSearchRequests,
    });
    if (isXlSurchargeTriggered(modelId, step.inputTokens)) {
      xlSurcharge = true;
    }
  }

  return {
    totalInputTokens,
    totalCachedInputTokens,
    totalCacheWriteTokens,
    totalOutputTokens,
    totalReasoningTokens,
    maxStepInputTokens,
    totalWebSearchRequests,
    costUsd: Number(costUsd.toFixed(6)),
    xlSurcharge,
  };
}

function formatTokShort(tokens: number): string {
  if (tokens >= 1_000_000) return `${(tokens / 1_000_000).toFixed(2)}M`;
  if (tokens >= 1000) return `${String(Math.round(tokens / 1000))}k`;
  return String(tokens);
}

function formatSignedTokens(delta: number): string {
  const sign = delta > 0 ? "+" : "-";
  const abs = Math.abs(delta);
  if (abs >= 1_000_000) return `${sign}${(abs / 1_000_000).toFixed(2)}M`;
  if (abs >= 1000) return `${sign}${(abs / 1000).toFixed(1)}k`;
  return `${sign}${String(abs)}`;
}

function formatXlSegment(
  limits: ModelContextLimits,
  measuredTokens: number,
): string {
  if (limits.xlThresholdTokens === null) {
    return measuredTokens >= 200_000
      ? "flat pricing (context >200k — prune stale tool output to keep multi-step & cache-miss costs low)"
      : "flat pricing";
  }
  const cliff = formatTokShort(limits.xlThresholdTokens);
  const mult = `${String(limits.xlInputMultiplier ?? 1)}x/${String(limits.xlOutputMultiplier ?? 1)}x`;
  const xlPct = Math.round((measuredTokens / limits.xlThresholdTokens) * 100);
  if (measuredTokens > limits.xlThresholdTokens) {
    return `xl_cliff=${cliff} (${mult}, ${String(xlPct)}% — EXCEEDED XL SURCHARGE: compact context.json immediately)`;
  }
  if (measuredTokens >= limits.warnAtTokens) {
    return `xl_cliff=${cliff} (${mult}, ${String(xlPct)}% — NEAR XL SURCHARGE: prune/compact context.json before crossing ${cliff})`;
  }
  return `xl_cliff=${cliff} (${mult}, ${String(xlPct)}%)`;
}

export function formatMeterLine(input: {
  readonly turn: number;
  readonly modelId: string;
  readonly estimatedTokens: number;
  readonly deltaTokens?: number | undefined;
  readonly contextWindow: number;
  readonly inputTokens: number;
  readonly cachedInputTokens: number;
  readonly outputTokens: number;
  readonly sessionCostUsd: number;
  readonly durationMs: number;
}): string {
  const limits = getModelContextLimits(input.modelId);
  const pct = Math.min(
    100,
    Math.round(
      (input.estimatedTokens / Math.max(1, input.contextWindow)) * 100,
    ),
  );
  const measured = Math.max(input.inputTokens, input.estimatedTokens);
  const xlNote = formatXlSegment(limits, measured);
  const sec = (input.durationMs / 1000).toFixed(1);
  const deltaSegment =
    input.deltaTokens !== undefined && input.deltaTokens !== 0
      ? ` delta=${formatSignedTokens(input.deltaTokens)}`
      : "";
  return `[meter] turn=${String(input.turn)} billing=API context=~${String(input.estimatedTokens)}/${String(input.contextWindow)} tok (${String(pct)}%)${deltaSegment} | in=${String(input.inputTokens)} (cached=${String(input.cachedInputTokens)}) out=${String(input.outputTokens)} | ${xlNote} | cost=$${input.sessionCostUsd.toFixed(4)} | elapsed=${sec}s`;
}

export function formatMidTurnXlWarning(input: {
  readonly modelId: string;
  readonly stepNumber: number;
  readonly stepInputTokens: number;
  readonly contextPath: string;
}): string | null {
  const limits = getModelContextLimits(input.modelId);
  if (
    limits.xlThresholdTokens === null ||
    input.stepInputTokens < limits.warnAtTokens
  ) {
    return null;
  }
  const xlNote = formatXlSegment(limits, input.stepInputTokens);
  return `[meter] mid-turn step=${String(input.stepNumber)} billing=API in=${String(input.stepInputTokens)} tok | ${xlNote} | Edit ${input.contextPath} to drop stale tool outputs before the next step.`;
}
