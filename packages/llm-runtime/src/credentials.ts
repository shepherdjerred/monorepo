import { requireNativeRoute } from "@shepherdjerred/llm-models";
import {
  GATEWAY_KEY_VARIABLE_PREFIX,
  GATEWAY_WORKLOADS_VARIABLE,
  gatewayKeyVariables,
  SHARED_GATEWAY_KEY_VARIABLE,
  type GatewayWorkload,
} from "@shepherdjerred/llm-policy/workloads";
import { normalizeGatewayUrl } from "./gateway.ts";
import type {
  AnthropicCredentials,
  GatewayCredentials,
  GoogleCredentials,
  ProviderCredentials,
} from "./types.ts";

/**
 * The environment contract for provider credentials, in one place.
 *
 * Under the gateway every service read a single router key, so each one
 * carried that field in its own typed config. Three providers with two
 * different authentication models would multiply that by six packages, and the
 * shapes are not application configuration — they are credentials and
 * bootstrap, which is what the environment is for here. Centralizing also
 * gives the deployment manifests and the architecture guard exactly one list of
 * names to agree on.
 *
 * Anthropic resolves to federation whenever the federation variables are
 * present, and to a static key otherwise. That ordering is deliberate and the
 * opposite of the Anthropic SDKs', which rank `ANTHROPIC_API_KEY` highest and
 * so let a leftover key silently shadow a federated workload.
 */
export type CredentialEnv = Readonly<Record<string, string | undefined>>;

function trimmed(value: string | undefined): string | undefined {
  const candidate = value?.trim();
  return candidate === undefined || candidate === "" ? undefined : candidate;
}

/**
 * One gateway key per named workload, for a process that runs several.
 *
 * `LLM_GATEWAY_WORKLOADS` names the workloads that use their own key, and
 * `LLM_GATEWAY_API_KEY_<NAME>` holds each one. Every other workload keeps using
 * `LLM_GATEWAY_API_KEY`, so workloads move one at a time.
 *
 * The keys are read once, at startup, and removed from the environment. After
 * that no child process can inherit them by accident; a child that calls models
 * gets exactly one key, from {@link gatewayChildEnv}.
 */
type WorkloadKeys = ReadonlyMap<GatewayWorkload, string>;

function workloadVariables(env: CredentialEnv): string[] {
  return Object.keys(env).filter(
    (name) =>
      env[name] !== undefined &&
      (name === GATEWAY_WORKLOADS_VARIABLE ||
        name.startsWith(GATEWAY_KEY_VARIABLE_PREFIX)),
  );
}

/** Read and check the whole contract; any mismatch throws and names its cause. */
function readWorkloadKeys(env: CredentialEnv): WorkloadKeys {
  const variables = gatewayKeyVariables(
    env[GATEWAY_WORKLOADS_VARIABLE],
    workloadVariables(env),
  );
  const keys = new Map<GatewayWorkload, string>();
  for (const [workload, variable] of variables) {
    const key = env[variable]?.trim();
    if (key === undefined || key === "") {
      throw new Error(
        `${GATEWAY_WORKLOADS_VARIABLE} lists "${workload}", but ${variable} is not set`,
      );
    }
    keys.set(workload, key);
  }
  return keys;
}

let taken: WorkloadKeys = new Map();

/** Check the workload keys and move them out of the environment, at startup. */
export function takeGatewayWorkloadKeys(
  env: Record<string, string | undefined> = Bun.env,
): void {
  const variables = workloadVariables(env);
  if (variables.length === 0) return;
  taken = readWorkloadKeys(env);
  for (const variable of variables) {
    Reflect.deleteProperty(env, variable);
  }
}

export function resetGatewayWorkloadKeysForTests(): void {
  taken = new Map();
}

/**
 * The workload's own key, or undefined while it still uses the shared one.
 * Keys that are still in the environment mean that this process never took them,
 * so its children would inherit them all.
 */
export function gatewayWorkloadKey(
  workload: GatewayWorkload | undefined,
  env: CredentialEnv,
): string | undefined {
  const [leftover] = workloadVariables(env);
  if (leftover !== undefined) {
    throw new Error(
      `${leftover} is still in the environment; import @shepherdjerred/llm-runtime/take-workload-keys first in this process's entry point`,
    );
  }
  return workload === undefined ? undefined : taken.get(workload);
}

/** Every key this process took, so that redaction can match them by value. */
export function takenGatewayKeys(): string[] {
  return [...taken.values()];
}

/**
 * Environment overrides for a child process that calls models as `workload`.
 * Once the workload has its own key, the child sees it as an ordinary
 * single-key process does, in place of the shared key. Before that, nothing
 * changes.
 */
export function gatewayChildEnv(
  workload: GatewayWorkload,
): Record<string, string> {
  const key = taken.get(workload);
  return key === undefined ? {} : { [SHARED_GATEWAY_KEY_VARIABLE]: key };
}

function anthropicFromEnv(
  env: CredentialEnv,
): AnthropicCredentials | undefined {
  const identityTokenFile = trimmed(env["ANTHROPIC_IDENTITY_TOKEN_FILE"]);
  const federationRuleId = trimmed(env["ANTHROPIC_FEDERATION_RULE_ID"]);
  const organizationId = trimmed(env["ANTHROPIC_ORGANIZATION_ID"]);
  const serviceAccountId = trimmed(env["ANTHROPIC_SERVICE_ACCOUNT_ID"]);

  const federationFields = {
    ANTHROPIC_IDENTITY_TOKEN_FILE: identityTokenFile,
    ANTHROPIC_FEDERATION_RULE_ID: federationRuleId,
    ANTHROPIC_ORGANIZATION_ID: organizationId,
    ANTHROPIC_SERVICE_ACCOUNT_ID: serviceAccountId,
  };
  const present = Object.entries(federationFields).filter(
    ([, value]) => value !== undefined,
  );

  if (present.length > 0) {
    // A partially-configured federation is a deployment mistake, not a reason
    // to quietly fall back to a static key.
    if (
      identityTokenFile === undefined ||
      federationRuleId === undefined ||
      organizationId === undefined ||
      serviceAccountId === undefined
    ) {
      const missing = Object.entries(federationFields)
        .filter(([, value]) => value === undefined)
        .map(([name]) => name);
      throw new Error(
        `Anthropic federation is partially configured; missing ${missing.join(", ")}`,
      );
    }
    const workspaceId = trimmed(env["ANTHROPIC_WORKSPACE_ID"]);
    return {
      kind: "federation",
      identityTokenFile,
      federationRuleId,
      organizationId,
      serviceAccountId,
      ...(workspaceId === undefined ? {} : { workspaceId }),
    };
  }

  const apiKey = trimmed(env["ANTHROPIC_API_KEY"]);
  return apiKey === undefined ? undefined : { kind: "apiKey", apiKey };
}

function googleFromEnv(env: CredentialEnv): GoogleCredentials | undefined {
  const apiKey = trimmed(env["GEMINI_API_KEY"]);
  return apiKey === undefined ? undefined : { apiKey };
}

function gatewayFromEnv(
  env: CredentialEnv,
  defaults: GatewayAttributionDefaults,
): GatewayCredentials | undefined {
  const rawUrl = trimmed(env["LLM_GATEWAY_URL"]);
  const apiKey = trimmed(env["LLM_GATEWAY_API_KEY"]);
  if (rawUrl === undefined && apiKey === undefined) {
    return undefined;
  }
  const url = rawUrl === undefined ? undefined : normalizeGatewayUrl(rawUrl);
  if (url === undefined || url === "" || apiKey === undefined) {
    const missing =
      url === undefined || url === ""
        ? "LLM_GATEWAY_URL"
        : "LLM_GATEWAY_API_KEY";
    throw new Error(`LLM gateway is partially configured; missing ${missing}`);
  }
  const caller = trimmed(env["LLM_GATEWAY_CALLER"]) ?? defaults.caller;
  const host = trimmed(env["LLM_GATEWAY_HOST"]);
  return {
    url,
    apiKey,
    ...(caller === undefined ? {} : { caller }),
    ...(host === undefined ? {} : { host }),
  };
}

/**
 * Attribution a process supplies for itself. A local tool names its own caller
 * so traces stay distinct when several tools share one developer virtual key;
 * an explicit `LLM_GATEWAY_CALLER` still wins.
 */
export type GatewayAttributionDefaults = {
  readonly caller?: string | undefined;
};

export type ProviderCredentialOptions = GatewayAttributionDefaults & {
  /**
   * The workload this call belongs to, in a process that runs several. Once it
   * has its own gateway key, that key is the only credential it gets: neither
   * the shared key nor a direct provider key stands in for it.
   */
  readonly workload?: GatewayWorkload | undefined;
};

/**
 * Read whichever providers this workload is configured for. A provider with no
 * configuration is simply absent; the runtime fails only if a model actually
 * routes there.
 */
export function providerCredentialsFromEnv(
  env: CredentialEnv = Bun.env,
  options: ProviderCredentialOptions = {},
): ProviderCredentials {
  const workloadKey = gatewayWorkloadKey(options.workload, env);
  if (workloadKey !== undefined) {
    const own = { ...env, LLM_GATEWAY_API_KEY: workloadKey };
    return { gateway: gatewayFromEnv(own, options) };
  }
  const gateway = gatewayFromEnv(env, options);
  const openaiKey = trimmed(env["OPENAI_API_KEY"]);
  const anthropic = anthropicFromEnv(env);
  const google = googleFromEnv(env);
  return {
    ...(gateway === undefined ? {} : { gateway }),
    ...(openaiKey === undefined ? {} : { openai: { apiKey: openaiKey } }),
    ...(anthropic === undefined ? {} : { anthropic }),
    ...(google === undefined ? {} : { google }),
  };
}

/**
 * Credentials for operator scripts, which call models only through the gateway.
 *
 * Direct provider keys in the environment are ignored rather than used as a
 * fallback, and a missing gateway setting is an error that names it. Deployed
 * services still read `providerCredentialsFromEnv`.
 */
export function gatewayCredentialsFromEnv(
  env: CredentialEnv = Bun.env,
  defaults: GatewayAttributionDefaults = {},
): { readonly gateway: GatewayCredentials } {
  const gateway = gatewayFromEnv(env, defaults);
  if (gateway === undefined) {
    throw new Error(
      "LLM gateway is not configured; set LLM_GATEWAY_URL and LLM_GATEWAY_API_KEY",
    );
  }
  return { gateway };
}

/**
 * Fail fast when the provider a model routes to has no credentials.
 *
 * The runtime already refuses at the first call, which is right for services.
 * A CLI that spends minutes fetching and enriching data before its first model
 * call wants the answer up front, and wants it to name the provider — "no
 * OpenAI credentials" is actionable where a generic "API key is required" is
 * not.
 */
export function requireCredentialsFor(
  modelId: string,
  credentials: ProviderCredentials = providerCredentialsFromEnv(),
): void {
  const { provider } = requireNativeRoute(modelId);
  if (
    credentials.gateway !== undefined &&
    normalizeGatewayUrl(credentials.gateway.url) !== "" &&
    credentials.gateway.apiKey.trim() !== ""
  ) {
    return;
  }
  if (credentials[provider] !== undefined) return;
  const hint = {
    openai: "OPENAI_API_KEY",
    anthropic: "ANTHROPIC_API_KEY or the ANTHROPIC_FEDERATION_* variables",
    google: "GEMINI_API_KEY",
  }[provider];
  throw new Error(
    `Model ${modelId} routes to ${provider}, but no ${provider} credentials are configured (set ${hint}, or LLM_GATEWAY_URL and LLM_GATEWAY_API_KEY)`,
  );
}
