import type { Construct } from "constructs";
import { EnvValue, Secret } from "cdk8s-plus-31";
import { onePasswordSecret } from "@shepherdjerred/homelab/cdk8s/src/misc/onepassword-vault.ts";

/** The gateway's bearer tokens. Each has its own 1Password item, so a reader gets only its token. */
const TOKENS = {
  /** `/admin/v1/*`. */
  ADMIN_TOKEN: "llm-gateway-admin-token",
  /** Batch reconciliation and price backfill. */
  LLM_GATEWAY_BATCH_RECONCILE_TOKEN: "llm-gateway-batch-reconciliation",
  /** Provider bills. */
  LLM_GATEWAY_BILLING_INGEST_TOKEN: "llm-gateway-billing-ingest",
  /** Workstation heartbeats. Toolkit holds this one, so it must grant nothing else. */
  LLM_GATEWAY_FLEET_HEARTBEAT_TOKEN: "llm-gateway-fleet-heartbeat",
};

/**
 * Sync one token into the scope's namespace.
 * @param id The construct ID prefix, which also seeds the Secret name
 */
export function llmGatewayToken(
  scope: Construct,
  id: string,
  token: keyof typeof TOKENS,
): EnvValue {
  const item = onePasswordSecret(scope, `${id}-1p`, TOKENS[token]);
  const secret = Secret.fromSecretName(scope, `${id}-secret`, item.name);
  return EnvValue.fromSecretValue({ secret, key: token });
}

export function llmBatchReconciliationEnv(
  scope: Construct,
  id: string,
): Record<string, EnvValue> {
  return {
    LLM_GATEWAY_BATCH_RECONCILE_TOKEN: llmGatewayToken(
      scope,
      id,
      "LLM_GATEWAY_BATCH_RECONCILE_TOKEN",
    ),
  };
}

/** Every token the gateway itself checks. */
export function llmGatewayServerTokens(
  scope: Construct,
): Record<string, EnvValue> {
  return {
    ...llmBatchReconciliationEnv(scope, "llm-gateway-batch-reconciliation"),
    ADMIN_TOKEN: llmGatewayToken(scope, "llm-gateway-admin", "ADMIN_TOKEN"),
    LLM_GATEWAY_BILLING_INGEST_TOKEN: llmGatewayToken(
      scope,
      "llm-gateway-billing-ingest",
      "LLM_GATEWAY_BILLING_INGEST_TOKEN",
    ),
    LLM_GATEWAY_FLEET_HEARTBEAT_TOKEN: llmGatewayToken(
      scope,
      "llm-gateway-fleet-heartbeat",
      "LLM_GATEWAY_FLEET_HEARTBEAT_TOKEN",
    ),
  };
}
