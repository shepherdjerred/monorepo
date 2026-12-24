import type { GatewayWorkload } from "@shepherdjerred/llm-policy/workloads";
import { gatewayChildEnv } from "@shepherdjerred/llm-runtime/gateway-workloads";
import { PROVIDER_CREDENTIAL_ENV_VARS } from "#shared/agent/provider-credentials.ts";

/**
 * Overrides for a repository script that calls models as one workload. Once
 * that workload has its own gateway key, the key is the only inference
 * credential the script gets. Until then the script inherits what it always did.
 */
export function llmChildEnvironment(
  workload: GatewayWorkload,
): Record<string, string | undefined> {
  const own = gatewayChildEnv(workload);
  if (Object.keys(own).length === 0) return {};
  const cleared = PROVIDER_CREDENTIAL_ENV_VARS.map(
    (name): [string, undefined] => [name, undefined],
  );
  return { ...Object.fromEntries(cleared), ...own };
}
