import type { Chart } from "cdk8s";
import { EnvValue, Secret, type ISecret, ServiceAccount } from "cdk8s-plus-31";
import { VIRTUAL_KEYS_DESIRED_STATE } from "@shepherdjerred/llm-policy";
import {
  GATEWAY_WORKLOADS_VARIABLE,
  gatewayKeyVariable,
  type GatewayWorkload,
} from "@shepherdjerred/llm-policy/workloads";
import { onePasswordSecret } from "@shepherdjerred/homelab/cdk8s/src/misc/onepassword-vault.ts";
import { llmBatchReconciliationEnv } from "@shepherdjerred/homelab/cdk8s/src/misc/llm/gateway-tokens.ts";
import { LLM_GATEWAY_ENDPOINT } from "@shepherdjerred/homelab/cdk8s/src/misc/first-party/endpoint.ts";
import { loadLlmCredentialItems } from "@shepherdjerred/homelab/scripts/platform-desired-state.ts";

/**
 * Where each workload's OpenTofu-written LLM credentials live. The operator-
 * applied `google` and `anthropic-federation` stacks create one 1Password item
 * per workload; the titles are committed desired state, so the manifests and
 * the stacks cannot disagree. A workload declared there but not yet applied
 * has no item, and its pod waits on the missing Secret rather than starting
 * without a credential.
 */
const ITEMS = loadLlmCredentialItems();

function federationIdentity(chart: Chart, workload: string) {
  const identity = ITEMS.anthropicFederation[workload];
  if (identity === undefined) {
    throw new Error(
      `LLM workload ${workload} is not declared in anthropic-federation desired state`,
    );
  }
  if (chart.namespace !== undefined && chart.namespace !== identity.namespace) {
    throw new Error(
      `Anthropic identity ${workload} belongs to namespace ${identity.namespace}`,
    );
  }
  return identity;
}

/** The dedicated pod identity matched by the Anthropic federation rule. */
export function createAnthropicFederationServiceAccount(
  chart: Chart,
  workload: string,
): ServiceAccount {
  const identity = federationIdentity(chart, workload);
  return new ServiceAccount(chart, identity.kubernetes_service_account, {
    metadata: { name: identity.kubernetes_service_account },
    automountToken: false,
  });
}

const SYNCED = new WeakMap<Chart, Map<string, ISecret>>();

/** Native Codex SDK workers use the owning workload's OpenAI project key. */
export function codexApiKeyEnvVars(secret: ISecret) {
  return {
    OPENAI_API_KEY: EnvValue.fromSecretValue({ secret, key: "OPENAI_API_KEY" }),
  };
}

/** Route `@shepherdjerred/llm-runtime` calls through the in-cluster `llm-gateway`. */
export function llmGatewayEnvVars(
  secret: ISecret,
  caller: string,
  reconciliationChart?: Chart,
) {
  return {
    LLM_GATEWAY_URL: EnvValue.fromValue(LLM_GATEWAY_ENDPOINT.url),
    LLM_GATEWAY_API_KEY: EnvValue.fromSecretValue({
      secret,
      key: "LLM_GATEWAY_API_KEY",
    }),
    LLM_GATEWAY_CALLER: EnvValue.fromValue(caller),
    ...(reconciliationChart === undefined
      ? {}
      : llmBatchReconciliationEnv(
          reconciliationChart,
          "infra-worker-batch-reconciliation",
        )),
  };
}

/**
 * Sync one OpenTofu-written item into the chart's namespace, once per chart.
 * The Secret shares the item's title, so a chart that asks twice (Scout's
 * backend and gateway shards) reuses the same objects.
 */
function syncedItem(chart: Chart, title: string): ISecret {
  const synced = SYNCED.get(chart) ?? new Map<string, ISecret>();
  SYNCED.set(chart, synced);
  const existing = synced.get(title);
  if (existing !== undefined) return existing;
  onePasswordSecret(chart, `llm-credential-${title}`, title, { name: title });
  const secret = Secret.fromSecretName(
    chart,
    `llm-credential-secret-${title}`,
    title,
  );
  synced.set(title, secret);
  return secret;
}

/**
 * Workloads whose worker runs untrusted code as the worker's own user. A
 * process that one job leaves behind can read the key that a later child gets,
 * so these workers cannot hold a key per workload until that code runs as
 * another user or in a sandbox.
 */
const UNISOLATED_WORKLOADS = new Map<GatewayWorkload, string>([
  ["temporal-scout-data-dragon", "scout-worker"],
  ["temporal-scout-queue-windows", "scout-worker"],
  ["temporal-scout-season-refresh", "scout-worker"],
  ["temporal-scout-tips-batch", "scout-worker"],
  ["temporal-deps-summary", "repo-worker"],
  ["temporal-vuln-link-remediation", "repo-worker"],
]);

/**
 * Give a process its own gateway key for each named workload, from the item
 * that `toolkit llm keys reconcile` writes. Workloads that are not named keep
 * using the shared key from {@link llmGatewayEnvVars}. A process that uses this
 * must import `@shepherdjerred/llm-runtime/take-workload-keys` first.
 */
export function llmWorkloadKeyEnvVars(
  chart: Chart,
  workloads: readonly GatewayWorkload[],
): Record<string, EnvValue> {
  if (workloads.length === 0) return {};
  const variables: Record<string, EnvValue> = {
    [GATEWAY_WORKLOADS_VARIABLE]: EnvValue.fromValue(workloads.join(",")),
  };
  for (const workload of workloads) {
    const variable = gatewayKeyVariable(workload);
    if (variable in variables) {
      throw new Error(`LLM workload ${workload} is named twice`);
    }
    const unisolated = UNISOLATED_WORKLOADS.get(workload);
    if (unisolated !== undefined) {
      throw new Error(
        `LLM workload ${workload} runs on ${unisolated}, which runs untrusted code as its own user and must keep a single key`,
      );
    }
    const key = VIRTUAL_KEYS_DESIRED_STATE.keys.find(
      (candidate) => candidate.name === workload,
    );
    if (key === undefined) {
      throw new Error(`LLM workload ${workload} is not declared in llm-policy`);
    }
    if (key.cutoverBlocker !== undefined) {
      throw new Error(
        `LLM workload ${workload} cannot move to its own key yet: ${key.cutoverBlocker}`,
      );
    }
    variables[variable] = EnvValue.fromSecretValue({
      secret: syncedItem(chart, key.onePassword.item),
      key: key.onePassword.field,
    });
  }
  return variables;
}

/** The workload's Gemini API key, minted by the Google stack. */
export function geminiApiKeyEnv(chart: Chart, workload: string): EnvValue {
  const title = ITEMS.gemini[workload];
  if (title === undefined) {
    throw new Error(
      `LLM workload ${workload} is not declared in google desired state`,
    );
  }
  return EnvValue.fromSecretValue({
    secret: syncedItem(chart, title),
    key: "GEMINI_API_KEY",
  });
}
