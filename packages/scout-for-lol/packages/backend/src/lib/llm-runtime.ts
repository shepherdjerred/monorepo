import { getModel } from "@shepherdjerred/llm-models";
import { createLlmRuntime, type LlmRuntime } from "@shepherdjerred/llm-runtime";
import type { LanguageModelMiddleware } from "ai";
import configuration from "#src/configuration.ts";
import { scoutCredentials } from "#src/configuration/inference.ts";
import { supportsOpenAiUltrafast } from "#src/lib/openai-service-tier.ts";
import { registry } from "#src/metrics/registry.ts";

let cachedRuntime: LlmRuntime | undefined;

export function getLlmRuntime(): LlmRuntime | undefined {
  if (!configuration.inferenceConfigured) return undefined;
  cachedRuntime ??= createLlmRuntime({
    credentials: scoutCredentials(configuration.environment, "text"),
    service: "scout-for-lol-backend",
    appName: "Scout for LoL",
    metricsRegister: registry,
  });
  return cachedRuntime;
}

export function resetLlmRuntimeForTests(): void {
  cachedRuntime = undefined;
}

/**
 * Return `{ temperature }` only when the catalog model declares temperature
 * support. Most reasoning models reject `temperature` with HTTP 400.
 */
export function optionalTemperature(
  model: string,
  temperature: number,
): { temperature?: number } {
  return getModel(model)?.capabilities.supportsTemperature === true
    ? { temperature }
    : {};
}

export type OpenAiProviderOptions = NonNullable<
  Parameters<
    NonNullable<LanguageModelMiddleware["wrapGenerate"]>
  >[0]["params"]["providerOptions"]
>;

type OpenAiServiceTier = "ultrafast" | "fast";
type OpenAiReasoningEffort = "low" | "medium" | "high";

/**
 * Merge OpenAI `serviceTier` (choosing `ultrafast` for supported models or an
 * optional fallback tier) and optional `reasoningEffort` into provider options
 * while preserving all existing provider/OpenAI keys.
 */
export function openAiServiceTierOptions(input: {
  model: string;
  providerOptions?: OpenAiProviderOptions | undefined;
  fallbackTier?: OpenAiServiceTier;
  reasoningEffort?: OpenAiReasoningEffort;
}): OpenAiProviderOptions | undefined {
  const serviceTier = supportsOpenAiUltrafast(input.model)
    ? "ultrafast"
    : input.fallbackTier;
  if (serviceTier === undefined && input.reasoningEffort === undefined) {
    return input.providerOptions;
  }
  return {
    ...input.providerOptions,
    openai: {
      ...input.providerOptions?.["openai"],
      ...(input.reasoningEffort === undefined
        ? {}
        : { reasoningEffort: input.reasoningEffort }),
      ...(serviceTier === undefined ? {} : { serviceTier }),
    },
  };
}

type ToolCallStatus = "limited" | "success" | "error";

type ToolCallMetric = {
  inc: (labels: { tool_name: string; status: ToolCallStatus }) => void;
};

type TrackedToolRunner = <T>(
  toolName: string,
  work: () => T | Promise<T>,
) => Promise<T>;

/**
 * Wraps agent tool executions with a per-run call ceiling and Prometheus
 * outcome accounting (`limited`, `success`, `error`).
 */
export function createTrackedToolRunner(options: {
  maxCalls: number;
  limitMessage: string;
  counter?: { toolCalls: number };
  metric: ToolCallMetric;
}): TrackedToolRunner {
  const counter = options.counter ?? { toolCalls: 0 };
  return async (toolName, work) => {
    counter.toolCalls++;
    if (counter.toolCalls > options.maxCalls) {
      options.metric.inc({ tool_name: toolName, status: "limited" });
      throw new Error(options.limitMessage);
    }
    try {
      const result = await work();
      options.metric.inc({ tool_name: toolName, status: "success" });
      return result;
    } catch (error) {
      options.metric.inc({ tool_name: toolName, status: "error" });
      throw error;
    }
  };
}
