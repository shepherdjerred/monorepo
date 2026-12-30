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
 * Whether Scout's OpenAI-routed models (Explore, AI reports) can run.
 * llm-runtime routes every provider through the gateway, so a workload is
 * configured iff gateway credentials are present.
 */
export function canReachOpenAi(credentials: ProviderCredentials): boolean {
  return credentials.gateway !== undefined;
}

export function inferenceConfiguredFor(environment: Stage): boolean {
  return canReachOpenAi(scoutCredentials(environment, "text"));
}
