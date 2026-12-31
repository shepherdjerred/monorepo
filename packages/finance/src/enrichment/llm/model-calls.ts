/** The model calls of one categorization run, charged to its limits. */

import {
  generateValidatedObject,
  StructuredOutputUsageError,
  webSearchTool,
  type LlmRuntime,
} from "@shepherdjerred/llm-runtime";
import {
  countProviderExecutedWebSearchRequests,
  parseNativeUsage,
} from "@shepherdjerred/llm-runtime/usage";
import { generateText } from "ai";
import { z } from "zod";
import { RESEARCH_SYSTEM_PROMPT } from "./prompt.ts";
import type { LlmCategorizerLimits, RunSpend } from "./run-limits.ts";

/**
 * The `finance` key in `packages/llm-policy` allows exactly these models, so
 * change both together.
 */
export const CLASSIFY_MODEL = "gpt-6-luna";
export const VERIFY_MODEL = "gpt-6.1-terra";
/** Search results are long, and were 92% of the cost on the larger model. */
export const RESEARCH_MODEL = CLASSIFY_MODEL;

const MAX_OUTPUT_TOKENS = 4096;
/** Only Anthropic models apply this; the run's cost limit bounds the others. */
const MAX_WEB_SEARCHES = 3;
const MAX_RESEARCH_CHARS = 4000;

export type ModelAnswer = {
  readonly category: string;
  readonly confidence: number;
  readonly merchant: string | null;
  readonly reasoning: string;
};

export type ModelCalls = {
  readonly classify: (request: AnswerRequest) => Promise<ModelAnswer>;
  readonly verify: (request: AnswerRequest) => Promise<ModelAnswer>;
  readonly research: (query: string) => Promise<string>;
};

export type AnswerRequest = {
  readonly system: string;
  readonly prompt: string;
  readonly categoryNames: readonly string[];
};

export function createModelCalls(
  runtime: LlmRuntime,
  spend: RunSpend,
  limits: LlmCategorizerLimits,
): ModelCalls {
  async function answer(
    request: AnswerRequest,
    pass: {
      readonly model: string;
      readonly workload: string;
      readonly reasoningEffort: "low" | "medium";
    },
  ): Promise<ModelAnswer> {
    spend.startCall();
    try {
      const result = await generateValidatedObject(runtime, {
        ...pass,
        schema: z.object({
          category: z.enum(request.categoryNames),
          confidence: z.number().min(0).max(1),
          merchant: z.string().nullable(),
          reasoning: z.string().min(1),
        }),
        schemaName: "finance_category",
        system: request.system,
        prompt: request.prompt,
        maxOutputTokens: MAX_OUTPUT_TOKENS,
        abortSignal: AbortSignal.timeout(limits.callTimeoutMs),
      });
      spend.record({
        costUsd: result.usage.catalogCostUsd,
        extraCalls: result.attempts.length - 1,
      });
      return result.object;
    } catch (error: unknown) {
      if (error instanceof StructuredOutputUsageError) {
        spend.record({
          costUsd: error.usage.catalogCostUsd,
          extraCalls: error.attempts.length - 1,
        });
      }
      throw error;
    }
  }

  return {
    classify: (request) =>
      answer(request, {
        model: CLASSIFY_MODEL,
        workload: "finance.categorize",
        reasoningEffort: "low",
      }),
    verify: (request) =>
      answer(request, {
        model: VERIFY_MODEL,
        workload: "finance.categorize.verify",
        reasoningEffort: "medium",
      }),
    research: async (query) => {
      spend.startCall();
      const result = await generateText({
        model: runtime.languageModel(RESEARCH_MODEL, ["tools", "webSearch"]),
        instructions: RESEARCH_SYSTEM_PROMPT,
        prompt: query,
        tools: {
          web_search: webSearchTool(runtime, RESEARCH_MODEL, MAX_WEB_SEARCHES),
        },
        maxOutputTokens: MAX_OUTPUT_TOKENS,
        abortSignal: AbortSignal.timeout(limits.callTimeoutMs),
        ...runtime.callOptions({
          workload: "finance.categorize.research",
          model: RESEARCH_MODEL,
        }),
      });
      const { catalogCostUsd } = parseNativeUsage({
        requestedModel: RESEARCH_MODEL,
        provider: runtime.providerFor(RESEARCH_MODEL).provider,
        providerExecutedWebSearchRequests:
          countProviderExecutedWebSearchRequests(result.content),
        usage: result.usage,
      });
      if (catalogCostUsd === undefined) {
        throw new Error(`No catalog price for web search on ${RESEARCH_MODEL}`);
      }
      spend.record({ costUsd: catalogCostUsd });
      return result.text.slice(0, MAX_RESEARCH_CHARS);
    },
  };
}
