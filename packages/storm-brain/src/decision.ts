import type {
  AggregateLlmUsage,
  DecisionResult,
} from "@shepherdjerred/llm-runtime";

/**
 * The model failed or the call never completed. `usage` is present when
 * tokens were already billed: meter it even though no verdict exists.
 */
export class BrainUpstreamError extends Error {
  readonly usage: AggregateLlmUsage | undefined;

  constructor(
    message: string,
    usage: AggregateLlmUsage | undefined,
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = "BrainUpstreamError";
    this.usage = usage;
  }
}

export type BrainDecision<Response> = {
  response: Response;
  usage: AggregateLlmUsage;
};

export function decisionAggregateUsage(
  result: DecisionResult,
): AggregateLlmUsage {
  const uncachedInput = Math.max(
    0,
    result.usage.inputTokens -
      result.usage.cachedInputTokens -
      result.usage.cacheWriteTokens,
  );
  return {
    tokens: {
      input: uncachedInput,
      output: result.usage.outputTokens,
      cachedInput: result.usage.cachedInputTokens,
      cacheWrite: result.usage.cacheWriteTokens,
      reasoning: result.usage.reasoningTokens,
      total: result.usage.totalTokens,
    },
    catalogCostUsd: result.catalogCostUsd ?? 0,
  };
}
