import { EnvValue, type ISecret } from "cdk8s-plus-31";
import openAiDesiredState from "homelab/src/tofu/openai/desired-state.json" with { type: "json" };

export const TEMPORAL_WORKER_VAULT_ITEM_ID = "mjgnqqh37jxyzseqrddde2jgaq";

type OpenAiWorkload<
  Account = keyof typeof openAiDesiredState.openai_service_accounts,
> = Account extends `temporal-workload-${infer Workload}` ? Workload : never;

// Add renovate-enrichment and reddit-outreach together after their capped
// keys are handed off and read back. Add the remaining workloads as verified.
const SCOPED_WORKLOADS: readonly OpenAiWorkload[] = [];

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
