import type { Chart } from "cdk8s";
import { EnvValue, type ISecret } from "cdk8s-plus-31";
import type { GatewayWorkload } from "@shepherdjerred/llm-policy/workloads";
import {
  codexApiKeyEnvVars,
  llmGatewayEnvVars,
  llmWorkloadKeyEnvVars,
} from "@shepherdjerred/homelab/cdk8s/src/misc/llm-provider-credentials.ts";
import openAiDesiredState from "homelab/src/tofu/openai/desired-state.json" with { type: "json" };

export const TEMPORAL_WORKER_VAULT_ITEM_ID = "mjgnqqh37jxyzseqrddde2jgaq";

type OpenAiWorkload<
  Account = keyof typeof openAiDesiredState.openai_service_accounts,
> = Account extends `temporal-workload-${infer Workload}` ? Workload : never;

// Add each workload after its scoped, capped key is handed off and read back.
// agent-task follows once its key scopes are applied.
const SCOPED_WORKLOADS: readonly OpenAiWorkload[] = [
  "renovate-enrichment",
  "renovate-proposal",
  "reddit-outreach",
  "storm-promotion",
  "glitter-context",
  "scout-queue-windows",
  "scout-season-refresh",
  "homelab-audit",
  "deps-summary",
  "main-vuln-remediation",
  "link-rot-remediation",
];

/** Keep the runtime's workload env names stable through the credential rollout. */
export function temporalWorkloadOpenAiEnv(
  secret: ISecret,
  workloads: readonly OpenAiWorkload[],
  scopedWorkloads: readonly OpenAiWorkload[] = SCOPED_WORKLOADS,
): Record<string, EnvValue> {
  const environment: Record<string, EnvValue> = {};
  for (const workload of workloads) {
    const { onepassword_targets: targets } =
      openAiDesiredState.openai_service_accounts[
        `temporal-workload-${workload}`
      ];
    const target = targets[0];
    if (
      targets.length !== 1 ||
      target?.vault_item_id !== TEMPORAL_WORKER_VAULT_ITEM_ID
    ) {
      throw new Error(
        `OpenAI workload ${workload} must target a field on the Temporal worker item`,
      );
    }
    environment[target.vault_field] = EnvValue.fromSecretValue({
      secret,
      key: scopedWorkloads.includes(workload)
        ? target.vault_field
        : "OPENAI_API_KEY",
    });
  }
  return environment;
}

type TemporalSuffix<T> = T extends `temporal-${infer Workload}`
  ? Workload
  : never;
type TemporalGatewayWorkload = Extract<
  OpenAiWorkload,
  TemporalSuffix<GatewayWorkload>
>;

/** Wire both the Temporal worker's shared gateway key and its per-workload keys. */
export function temporalWorkerGatewayEnv(
  chart: Chart,
  secret: ISecret,
  options: {
    caller: string;
    workloads: readonly TemporalGatewayWorkload[];
    batchReconciliation?: boolean;
  },
): Record<string, EnvValue> {
  const gatewayWorkloads: GatewayWorkload[] = options.workloads.map(
    (workload): GatewayWorkload => `temporal-${workload}`,
  );
  return {
    ...codexApiKeyEnvVars(secret),
    ...llmGatewayEnvVars(
      secret,
      options.caller,
      options.batchReconciliation === true ? chart : undefined,
    ),
    ...llmWorkloadKeyEnvVars(chart, gatewayWorkloads),
    ...temporalWorkloadOpenAiEnv(secret, options.workloads),
  };
}
