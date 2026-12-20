import type { Construct } from "constructs";
import { EnvValue, Secret, type ISecret } from "cdk8s-plus-31";
import { onePasswordSecret } from "@shepherdjerred/homelab/cdk8s/src/misc/onepassword-vault.ts";

export function llmBatchReconciliationEnv(
  scope: Construct,
  id: string,
): Record<string, EnvValue> {
  const item = onePasswordSecret(
    scope,
    `${id}-1p`,
    "llm-gateway-batch-reconciliation",
  );
  const secret = Secret.fromSecretName(scope, `${id}-secret`, item.name);
  return {
    LLM_GATEWAY_BATCH_RECONCILE_TOKEN: EnvValue.fromSecretValue({
      secret,
      key: "LLM_GATEWAY_BATCH_RECONCILE_TOKEN",
    }),
  };
}

export function llmGatewayOperatorEnv(
  scope: Construct,
  adminSecret: ISecret,
): Record<string, EnvValue> {
  return {
    ...llmBatchReconciliationEnv(scope, "llm-gateway-batch-reconciliation"),
    ADMIN_TOKEN: EnvValue.fromSecretValue({
      secret: adminSecret,
      key: "ADMIN_TOKEN",
    }),
  };
}
