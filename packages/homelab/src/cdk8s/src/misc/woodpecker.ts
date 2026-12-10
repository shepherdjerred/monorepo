import {
  PooledAdmissionBudgetSchema,
  queueWorkflows,
} from "@shepherdjerred/root-scripts/lib/ci/admission-budget.ts";
import rawCiAdmissionBudget from "./ci-admission-budget.json" with { type: "json" };

/**
 * The CI admission budget, from its language-neutral source
 * (`ci-admission-budget.json`), which the root admission-budget check also
 * reads to prove the generated pipeline fits it.
 */
export const CI_ADMISSION_BUDGET =
  PooledAdmissionBudgetSchema.parse(rawCiAdmissionBudget);

export type CiAgentPool = keyof typeof CI_ADMISSION_BUDGET.pools;

/**
 * Pools whose agent creates RAM workspace claims instead of NVMe ones. An
 * agent runs for each only while the budget gives it slots.
 */
export const CI_RAM_WORKSPACE_POOLS = [
  "pr-ram",
  "main-ram",
] as const satisfies readonly CiAgentPool[];

/**
 * Every pool whose pods queue for compute quota: PR, main, their RAM
 * workspace pools and maintenance.
 */
export const CI_COMPUTE_WORKFLOWS = queueWorkflows(
  CI_ADMISSION_BUDGET.pools,
  "default",
);

/** The pr-light pool: short, service-free PR checks in a reserved queue. */
export const CI_LIGHT_WORKFLOWS = queueWorkflows(
  CI_ADMISSION_BUDGET.pools,
  "ci-light",
);

export const CI_GATE_WORKFLOWS = queueWorkflows(
  CI_ADMISSION_BUDGET.pools,
  "ci-gates",
);

/**
 * Label on every agent Deployment carrying its `WOODPECKER_MAX_WORKFLOWS`.
 *
 * kube-state-metrics exports it (`deployments=[...]` in its label allowlist,
 * resources/argo-applications/observability/grafana-values.ts) as
 * `kube_deployment_labels{label_ci_sjer_red_max_workflows}`, and the
 * `WoodpeckerAgentDisconnected` alert sums it over the available agents. That
 * makes the alert's expected capacity what the cluster runs, not what this
 * source says: the two differ between a cap change merging and its agent
 * rollout. The three places must agree; each names the others.
 */
export const CI_AGENT_MAX_WORKFLOWS_LABEL = "ci.sjer.red/max-workflows";

/** Public origin GitHub reaches for webhooks and OAuth callbacks. */
export const WOODPECKER_PUBLIC_HOST = "https://woodpecker.sjer.red";

/** Port the server serves HTTP (web UI, webhooks, OAuth) on. */
export const WOODPECKER_HTTP_PORT = 8000;

/** Port agents reach the server's gRPC endpoint on. */
export const WOODPECKER_GRPC_PORT = 9000;
