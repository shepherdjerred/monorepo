/**
 * Every workload that has its own gateway key, in the order the policy file
 * lists them. Importing the JSON would widen the names to `string`, so they are
 * spelled out here for the type, and a test keeps the two lists equal. This
 * module imports nothing, so a service that needs only the names stays small.
 */
export const GATEWAY_WORKLOADS = [
  "temporal-renovate-enrichment",
  "temporal-renovate-proposal",
  "temporal-reddit-outreach",
  "temporal-storm-promotion",
  "temporal-glitter-context",
  "temporal-scout-queue-windows",
  "temporal-scout-season-refresh",
  "temporal-scout-tips-batch",
  "temporal-scout-data-dragon",
  "temporal-homelab-audit",
  "temporal-deps-summary",
  "temporal-vuln-link-remediation",
  "temporal-agent-task",
  "scout-prod-text",
  "scout-prod-voice",
  "scout-beta-text",
  "scout-beta-voice",
  "media-api",
  "media-network",
  "storm-brain-v2",
  "streambot-voice",
  "streambot-curators",
  "tasknotes-server",
  "ci-release-refiner",
  "hermes",
  "herdr-naming",
  "monarch",
  "mc-harness",
  "pr-fleet",
  "developer",
] as const;

export type GatewayWorkload = (typeof GATEWAY_WORKLOADS)[number];

/** Comma-separated workloads that a process calls with their own key. */
export const GATEWAY_WORKLOADS_VARIABLE = "LLM_GATEWAY_WORKLOADS";

/** The key a process uses for every workload that is not in that list. */
export const SHARED_GATEWAY_KEY_VARIABLE = "LLM_GATEWAY_API_KEY";

/** Every per-workload key variable starts with this. */
export const GATEWAY_KEY_VARIABLE_PREFIX = `${SHARED_GATEWAY_KEY_VARIABLE}_`;

/** The variable that holds one workload's key, for manifests and services alike. */
export function gatewayKeyVariable(workload: GatewayWorkload): string {
  return `${GATEWAY_KEY_VARIABLE_PREFIX}${workload.replaceAll("-", "_").toUpperCase()}`;
}

/** The declared workload with this name, if there is one. */
export function findGatewayWorkload(name: string): GatewayWorkload | undefined {
  return GATEWAY_WORKLOADS.find((workload) => workload === name);
}
