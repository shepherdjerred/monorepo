import type { GatewayWorkload } from "@shepherdjerred/llm-policy/workloads";
import { gatewayWorkloadKey } from "@shepherdjerred/llm-runtime/credentials";

export const OPENAI_WORKLOAD_CREDENTIALS = {
  "security-assessment": "OPENAI_API_KEY_SECURITY_ASSESSMENT",
  "deps-summary": "OPENAI_API_KEY_DEPS_SUMMARY",
  "glitter-context": "OPENAI_API_KEY_GLITTER_CONTEXT",
  "homelab-audit": "OPENAI_API_KEY_HOMELAB_AUDIT",
  "link-rot-remediation": "OPENAI_API_KEY_LINK_ROT_REMEDIATION",
  "main-vuln-remediation": "OPENAI_API_KEY_MAIN_VULN_REMEDIATION",
  "reddit-outreach": "OPENAI_API_KEY_REDDIT_OUTREACH",
  "renovate-enrichment": "OPENAI_API_KEY_RENOVATE_ENRICHMENT",
  "renovate-proposal": "OPENAI_API_KEY_RENOVATE_PROPOSAL",
  "scout-queue-windows": "OPENAI_API_KEY_SCOUT_QUEUE_WINDOWS",
  "scout-season-refresh": "OPENAI_API_KEY_SCOUT_SEASON_REFRESH",
  "storm-promotion": "OPENAI_API_KEY_STORM_PROMOTION",
} as const;

export type OpenAiWorkload = keyof typeof OPENAI_WORKLOAD_CREDENTIALS;

/** The llm-policy key that each job uses once it has moved off the shared one. */
export const GATEWAY_WORKLOAD_OF = {
  "security-assessment": "temporal-security-assessment",
  "deps-summary": "temporal-deps-summary",
  "glitter-context": "temporal-glitter-context",
  "homelab-audit": "temporal-homelab-audit",
  "link-rot-remediation": "temporal-vuln-link-remediation",
  "main-vuln-remediation": "temporal-vuln-link-remediation",
  "reddit-outreach": "temporal-reddit-outreach",
  "renovate-enrichment": "temporal-renovate-enrichment",
  "renovate-proposal": "temporal-renovate-proposal",
  "scout-queue-windows": "temporal-scout-queue-windows",
  "scout-season-refresh": "temporal-scout-season-refresh",
  "storm-promotion": "temporal-storm-promotion",
} as const satisfies Record<OpenAiWorkload, GatewayWorkload>;

type CredentialEnvironment = Readonly<Record<string, string | undefined>>;

export function openAiWorkloadKey(
  workload: OpenAiWorkload,
  env: CredentialEnvironment = Bun.env,
): string | undefined {
  const scoped = env[OPENAI_WORKLOAD_CREDENTIALS[workload]]?.trim();
  if (scoped !== undefined && scoped !== "") return scoped;
  // Development and the offline/eval entry points accept the operator's own
  // generic key. Production must fail closed across workload boundaries.
  if (
    env["ENVIRONMENT"] === "production" ||
    env["TEMPORAL_NAMESPACE"] === "prod"
  )
    return undefined;
  const local = env["OPENAI_API_KEY"]?.trim();
  return local === "" ? undefined : local;
}

export function requireOpenAiWorkloadKey(
  workload: OpenAiWorkload,
  env?: CredentialEnvironment,
): string {
  const key = openAiWorkloadKey(workload, env);
  if (key === undefined)
    throw new Error(
      `${OPENAI_WORKLOAD_CREDENTIALS[workload]} is required for ${workload}`,
    );
  return key;
}

/** Only a dedicated gateway key enforces the workload's own budget. */
export function hasDedicatedGatewayKey(
  workload: OpenAiWorkload,
  env: CredentialEnvironment = Bun.env,
): boolean {
  return gatewayWorkloadKey(GATEWAY_WORKLOAD_OF[workload], env) !== undefined;
}
