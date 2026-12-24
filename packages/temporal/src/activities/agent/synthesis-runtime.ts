import { generateText } from "ai";
import {
  createLlmRuntime,
  providerCredentialsFromEnv,
} from "@shepherdjerred/llm-runtime";
import {
  serializeBodyAttribute,
  withLlmSpan,
} from "@shepherdjerred/llm-observability/span-helpers";
import { register } from "#observability/metrics.ts";
import { recordAiProviderBudgetDeferred } from "#observability/metrics-ai-budget.ts";
import {
  GATEWAY_WORKLOAD_OF,
  openAiWorkloadKey,
  type OpenAiWorkload,
} from "#shared/agent/openai-workload-credentials.ts";
import {
  providerBudgetFailure,
  rejectOpenAiBudgetResponses,
} from "#lib/agent-runner/provider-budget.ts";

type Runtime = ReturnType<typeof createLlmRuntime>;
type RequestGuard = <T>(request: () => Promise<T>) => Promise<T>;
const runtimes = new Map<OpenAiWorkload, Runtime>();

export function temporalLlmCredentials(workload: OpenAiWorkload) {
  return providerCredentialsFromEnv(
    {
      ...Bun.env,
      OPENAI_API_KEY: openAiWorkloadKey(workload),
    },
    { workload: GATEWAY_WORKLOAD_OF[workload] },
  );
}

/** Whether the workload can reach OpenAI, through the gateway or directly. */
export function canCallOpenAi(workload: OpenAiWorkload): boolean {
  const { gateway, openai } = temporalLlmCredentials(workload);
  return gateway !== undefined || openai !== undefined;
}

export function temporalLlmRuntime(
  // Renovate's public researcher and summarizer also serve the local eval runner.
  workload: OpenAiWorkload = "renovate-enrichment",
): Runtime {
  const existing = runtimes.get(workload);
  if (existing !== undefined) return existing;
  const runtime = createTemporalLlmRuntime(workload);
  runtimes.set(workload, runtime);
  return runtime;
}

export function createTemporalLlmRuntime(
  workload: OpenAiWorkload,
  guard?: RequestGuard,
): Runtime {
  // No up-front credential check: which provider a call needs depends on the
  // model it asks for, and the runtime refuses loudly at that point. Demanding
  // every provider here would stop a Temporal worker that only ever calls one.
  const credentials = temporalLlmCredentials(workload);
  const fetchProvider = rejectOpenAiBudgetResponses(fetch, {
    gatewayUrl: credentials.gateway?.url,
  });
  return createLlmRuntime({
    credentials,
    service: "temporal",
    appName: "shepherdjerred-temporal",
    metricsRegister: register,
    fetch:
      guard === undefined
        ? fetchProvider
        : (input, init) => guard(() => fetchProvider(input, init)),
  });
}

const SYNTHESIS_MODEL = "gpt-6.1-sol";
const SYNTHESIS_MAX_OUTPUT_TOKENS = 300;

function firstWords(value: string, maximum: number): string {
  return value.trim().split(/\s+/).slice(0, maximum).join(" ");
}

/**
 * Generate a short prose synthesis over already-collected evidence.
 *
 * The synthesis is decorative: callers own the verdict, and a synthesis that
 * cannot be produced must degrade to `undefined` rather than fail the report.
 */
export async function generateBoundedSynthesis(input: {
  credentialWorkload: OpenAiWorkload;
  callSite: string;
  workload: string;
  prompt: string;
  maxWords: number;
}): Promise<string | undefined> {
  try {
    const llm = temporalLlmRuntime(input.credentialWorkload);
    return await withLlmSpan(
      {
        service: "temporal",
        callSite: input.callSite,
        system: llm.providerFor(SYNTHESIS_MODEL).provider,
      },
      {
        model: SYNTHESIS_MODEL,
        maxTokens: SYNTHESIS_MAX_OUTPUT_TOKENS,
        temperature: undefined,
        topP: undefined,
        stopSequences: undefined,
      },
      async (span) => {
        span.setAttribute(
          "gen_ai.input.messages",
          serializeBodyAttribute({ prompt: input.prompt }),
        );
        const result = await generateText({
          model: llm.languageModel(SYNTHESIS_MODEL),
          prompt: input.prompt,
          maxOutputTokens: SYNTHESIS_MAX_OUTPUT_TOKENS,
          maxRetries: 2,
          ...llm.callOptions({ workload: input.workload }),
        });
        span.setAttribute(
          "gen_ai.output.messages",
          serializeBodyAttribute(result.text),
        );
        const text = result.text.trim();
        return text === "" ? undefined : firstWords(text, input.maxWords);
      },
    );
  } catch (error: unknown) {
    const budget = providerBudgetFailure(error);
    if (budget !== undefined) {
      recordAiProviderBudgetDeferred(input.credentialWorkload, budget.code);
    }
    console.warn(
      `${input.callSite} synthesis unavailable: ${error instanceof Error ? error.message : String(error)}`,
    );
    return undefined;
  }
}
