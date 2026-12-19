import {
  type ProviderCredentials,
  providerCredentialsFromEnv,
} from "@shepherdjerred/llm-runtime";

/**
 * Whether Scout's OpenAI-routed models (Explore, AI reports) can run. The
 * gateway counts on its own: llm-runtime sends every provider through it when
 * it is configured, so a workload holding only a gateway virtual key is fully
 * configured. A direct OpenAI key still counts for local development without a
 * gateway. Asked of the runtime's own resolver so the environment contract has
 * one home.
 */
export function canReachOpenAi(credentials: ProviderCredentials): boolean {
  return credentials.gateway !== undefined || credentials.openai !== undefined;
}

export function inferenceConfiguredFromEnv(): boolean {
  return canReachOpenAi(providerCredentialsFromEnv());
}
