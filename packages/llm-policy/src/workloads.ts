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
  "temporal-security-assessment",
  "temporal-agent-task",
  "scout-prod-text",
  "scout-prod-voice",
  "scout-beta-text",
  "scout-beta-voice",
  "media-api",
  "media-network",
  "support-drafting",
  "support-moderation",
  "orange-categorizer",
  "antispam",
  "storm-brain-v2",
  "streambot-voice",
  "streambot-curators",
  "tasknotes-server",
  "ci-release-refiner",
  "hermes",
  "herdr-naming",
  "finance",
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

function listedWorkloads(list: string | undefined): Set<GatewayWorkload> {
  const listed = new Set<GatewayWorkload>();
  if (list === undefined) return listed;
  for (const entry of list.split(",")) {
    const name = entry.trim();
    if (name === "") {
      throw new Error(
        `${GATEWAY_WORKLOADS_VARIABLE} has an empty entry in "${list}"`,
      );
    }
    const workload = findGatewayWorkload(name);
    if (workload === undefined) {
      throw new Error(
        `${GATEWAY_WORKLOADS_VARIABLE} lists "${name}", which llm-policy does not declare`,
      );
    }
    if (listed.has(workload)) {
      throw new Error(`${GATEWAY_WORKLOADS_VARIABLE} lists "${name}" twice`);
    }
    listed.add(workload);
  }
  return listed;
}

/**
 * The variable that holds the key of each workload in `list`. Throws when the
 * list is wrong, or when a variable in `present` is for a workload that it does
 * not name. It takes names only, so it never sees a key.
 */
export function gatewayKeyVariables(
  list: string | undefined,
  present: readonly string[],
): ReadonlyMap<GatewayWorkload, string> {
  const variables = new Map<GatewayWorkload, string>();
  for (const workload of listedWorkloads(list)) {
    variables.set(workload, gatewayKeyVariable(workload));
  }
  const expected = new Set([GATEWAY_WORKLOADS_VARIABLE, ...variables.values()]);
  for (const name of present) {
    if (!expected.has(name)) {
      throw new Error(
        `${name} is set, but ${GATEWAY_WORKLOADS_VARIABLE} does not list its workload`,
      );
    }
  }
  return variables;
}
