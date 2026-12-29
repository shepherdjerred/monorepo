import {
  GATEWAY_WORKLOADS,
  gatewayKeyVariable,
} from "@shepherdjerred/llm-policy/workloads";
import { OPENAI_WORKLOAD_CREDENTIALS } from "./openai-workload-credentials.ts";

export type AgentTaskProvider = "codex" | "claude";

// Direct inference keys, provider or LLM gateway virtual key. No agent may
// inherit one from the worker; a runner passes its own explicitly.
export const DIRECT_PROVIDER_CREDENTIAL_KEYS = [
  "ANTHROPIC_API_KEY",
  "CODEX_ACCESS_TOKEN",
  "CODEX_API_KEY",
  "CODEX_AUTH_JSON_B64",
  "GEMINI_API_KEY",
  "GOOGLE_GENERATIVE_AI_API_KEY",
  "GROQ_API_KEY",
  "LLM_GATEWAY_API_KEY",
  ...GATEWAY_WORKLOADS.map((workload) => gatewayKeyVariable(workload)),
  "OPENAI_API_KEY",
  ...Object.values(OPENAI_WORKLOAD_CREDENTIALS),
  "XAI_API_KEY",
] as const;

// Every inference credential the worker can hold, direct or subscription.
export const PROVIDER_CREDENTIAL_ENV_VARS = [
  ...DIRECT_PROVIDER_CREDENTIAL_KEYS,
  "CLAUDE_CODE_OAUTH_TOKEN",
] as const;

const PROVIDER_CREDENTIAL_ENV_VAR_SET = new Set<string>(
  PROVIDER_CREDENTIAL_ENV_VARS,
);

export function isProviderCredentialKey(key: string): boolean {
  return PROVIDER_CREDENTIAL_ENV_VAR_SET.has(key);
}
