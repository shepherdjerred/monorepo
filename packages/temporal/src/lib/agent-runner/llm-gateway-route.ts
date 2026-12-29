import { hostname } from "node:os";
import { providerCredentialsFromEnv } from "@shepherdjerred/llm-runtime";
import {
  GATEWAY_WORKLOAD_OF,
  requireOpenAiWorkloadKey,
  type OpenAiWorkload,
} from "#shared/agent/openai-workload-credentials.ts";
import type { CodexApiAuth } from "./contract.ts";

type SourceEnvironment = Readonly<Record<string, string | undefined>>;

/**
 * The gateway caller for every provider subprocess the agent runner launches.
 * The worker's own `LLM_GATEWAY_CALLER` names the poller's in-process model
 * calls; coding-agent turns are attributed separately, by job.
 */
export const AGENT_RUNNER_GATEWAY_CALLER = "temporal-agent-runner";

/**
 * Resolve the API credential for one automated Codex job.
 *
 * A worker configured for the LLM gateway always uses it, so the provider
 * subprocess holds a revocable, budgeted virtual key instead of an OpenAI
 * project key. Only a worker with no gateway configuration — local
 * development — falls back to the job's own OpenAI key.
 */
export function codexApiAuth(
  workload: OpenAiWorkload,
  env: SourceEnvironment = Bun.env,
): CodexApiAuth {
  const { gateway } = providerCredentialsFromEnv(env, {
    workload: GATEWAY_WORKLOAD_OF[workload],
  });
  if (gateway !== undefined) {
    return {
      kind: "llm-gateway",
      url: gateway.url,
      apiKey: gateway.apiKey,
      workload,
    };
  }
  return {
    kind: "openai-api-key",
    apiKey: requireOpenAiWorkloadKey(workload, env),
  };
}

type CodexCredential =
  | { apiKey: string }
  | {
      gateway: { url: string; apiKey: string; caller: string };
      attribution: { host: string; workload: string };
    };

/**
 * The `createCodexConfig` credential for an API-billed turn: a gateway turn is
 * attributed to the agent runner, this pod, and the job's workload.
 */
export function codexCredentialInput(auth: CodexApiAuth): CodexCredential {
  if (auth.kind === "openai-api-key") return { apiKey: auth.apiKey };
  return {
    gateway: {
      url: auth.url,
      apiKey: auth.apiKey,
      caller: AGENT_RUNNER_GATEWAY_CALLER,
    },
    attribution: { host: hostname(), workload: auth.workload },
  };
}
