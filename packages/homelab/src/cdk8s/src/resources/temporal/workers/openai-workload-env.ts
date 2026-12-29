import type { Chart } from "cdk8s";
import type { EnvValue, ISecret } from "cdk8s-plus-31";
import type { GatewayWorkload } from "@shepherdjerred/llm-policy/workloads";
import {
  llmGatewayEnvVars,
  llmWorkloadKeyEnvVars,
} from "@shepherdjerred/homelab/cdk8s/src/misc/llm-provider-credentials.ts";

export const TEMPORAL_WORKER_VAULT_ITEM_ID = "mjgnqqh37jxyzseqrddde2jgaq";

type TemporalSuffix<T> = T extends `temporal-${infer Workload}`
  ? Workload
  : never;
type TemporalGatewayWorkload = TemporalSuffix<GatewayWorkload>;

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
    ...llmGatewayEnvVars(
      secret,
      options.caller,
      options.batchReconciliation === true ? chart : undefined,
    ),
    ...llmWorkloadKeyEnvVars(chart, gatewayWorkloads),
  };
}
