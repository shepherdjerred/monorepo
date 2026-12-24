import {
  type ProviderCredentials,
  providerCredentialsFromEnv,
} from "@shepherdjerred/llm-runtime";

type Stage = "dev" | "beta" | "prod";

/**
 * Scout runs two workloads per stage, text and voice, each with its own gateway
 * key once it has moved off the stage's shared one. Development has neither.
 */
export function scoutCredentials(
  environment: Stage,
  use: "text" | "voice",
): ProviderCredentials {
  return providerCredentialsFromEnv(Bun.env, {
    workload: environment === "dev" ? undefined : `scout-${environment}-${use}`,
  });
}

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

export function inferenceConfiguredFor(environment: Stage): boolean {
  return canReachOpenAi(scoutCredentials(environment, "text"));
}
