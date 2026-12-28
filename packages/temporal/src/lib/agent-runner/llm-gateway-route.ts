import { hostname } from "node:os";
import { providerCredentialsFromEnv } from "@shepherdjerred/llm-runtime";
import {
  GATEWAY_WORKLOAD_OF,
  requireOpenAiWorkloadKey,
  type OpenAiWorkload,
} from "#shared/agent/openai-workload-credentials.ts";
import type { CodexApiAuth } from "./contract.ts";

type SourceEnvironment = Readonly<Record<string, string | undefined>>;

/**
 * Route subscription coding CLIs (Claude Code and Codex) through the LLM
 * gateway's CONNECT proxy, which intercepts subscription hosts (`api.anthropic.com`,
 * `chatgpt.com`) to record and attribute traffic and blindly tunnels every other host.
 */
export type AgentLlmProxyRoute = {
  /** `http://<caller-host>@<proxy>:<port>`; the username is the trace's host. */
  readonly url: string;
  /** PEM file holding only the gateway's public CA certificate. */
  readonly caCertificateFile: string;
};

export type ProxyRoutedProvider = "claude" | "codex";

/**
 * The gateway caller for every provider subprocess the agent runner launches.
 * The worker's own `LLM_GATEWAY_CALLER` names the poller's in-process model
 * calls; coding-agent turns are attributed separately, by job.
 */
export const AGENT_RUNNER_GATEWAY_CALLER = "temporal-agent-runner";

/** Proxy URL (`http://<caller-host>@host:port`) for subscription coding CLIs. */
export const AGENT_LLM_PROXY_URL_ENV = "AGENT_LLM_PROXY_URL";
/** Public gateway CA that subscription coding CLIs trust for intercepted hosts. */
export const AGENT_LLM_PROXY_CA_FILE_ENV = "AGENT_LLM_PROXY_CA_FILE";

/**
 * Hosts coding CLIs reach directly: loopback and in-cluster Services.
 * The proxy only ever sees public HTTPS.
 */
const AGENT_PROXY_BYPASS = [
  "localhost",
  "127.0.0.1",
  "::1",
  ".svc",
  ".cluster.local",
] as const;

/**
 * Resolve the API credential for one automated Codex job.
 *
 * A worker configured for the LLM gateway always uses it, so the provider
 * subprocess holds a revocable, budgeted virtual key instead of an OpenAI
 * project key. Only a worker with no gateway configuration — local
 * development — falls back to the job's own OpenAI key.
 */
export function codexApiAuth(
  workload: OpenAiWorkload,
  env: SourceEnvironment = Bun.env,
): CodexApiAuth {
  const { gateway } = providerCredentialsFromEnv(env, {
    workload: GATEWAY_WORKLOAD_OF[workload],
  });
  if (gateway !== undefined) {
    return {
      kind: "llm-gateway",
      url: gateway.url,
      apiKey: gateway.apiKey,
      workload,
    };
  }
  return {
    kind: "openai-api-key",
    apiKey: requireOpenAiWorkloadKey(workload, env),
  };
}

type CodexCredential =
  | { apiKey: string }
  | {
      gateway: { url: string; apiKey: string; caller: string };
      attribution: { host: string; workload: string };
    };

/**
 * The `createCodexConfig` credential for an API-billed turn: a gateway turn is
 * attributed to the agent runner, this pod, and the job's workload.
 */
export function codexCredentialInput(auth: CodexApiAuth): CodexCredential {
  if (auth.kind === "openai-api-key") return { apiKey: auth.apiKey };
  return {
    gateway: {
      url: auth.url,
      apiKey: auth.apiKey,
      caller: AGENT_RUNNER_GATEWAY_CALLER,
    },
    attribution: { host: hostname(), workload: auth.workload },
  };
}

function configured(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed === undefined || trimmed === "" ? undefined : trimmed;
}

/** Read the agent worker's gateway proxy route; both variables or neither. */
export async function agentLlmProxyRoute(
  env: SourceEnvironment = Bun.env,
): Promise<AgentLlmProxyRoute | undefined> {
  const url = configured(env[AGENT_LLM_PROXY_URL_ENV]);
  const caCertificateFile = configured(env[AGENT_LLM_PROXY_CA_FILE_ENV]);
  if (url === undefined && caCertificateFile === undefined) return undefined;
  if (url === undefined || caCertificateFile === undefined) {
    const missing =
      url === undefined ? AGENT_LLM_PROXY_URL_ENV : AGENT_LLM_PROXY_CA_FILE_ENV;
    throw new Error(
      `The agent LLM proxy route is partially configured; missing ${missing}`,
    );
  }
  const parsed = new URL(url);
  if (parsed.protocol !== "http:" || parsed.username === "") {
    throw new Error(
      `${AGENT_LLM_PROXY_URL_ENV} must be an http:// proxy URL naming the caller host as its username`,
    );
  }
  if (parsed.password !== "") {
    throw new Error(
      `${AGENT_LLM_PROXY_URL_ENV} carries only a caller host, never a password`,
    );
  }
  let caPem: string;
  try {
    caPem = await Bun.file(caCertificateFile).text();
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error(
      `${AGENT_LLM_PROXY_CA_FILE_ENV} is not readable at ${caCertificateFile}: ${detail}`,
      { cause: error },
    );
  }
  if (!caPem.includes("-----BEGIN CERTIFICATE-----")) {
    throw new Error(
      `${AGENT_LLM_PROXY_CA_FILE_ENV} at ${caCertificateFile} does not contain a PEM certificate`,
    );
  }
  return { url, caCertificateFile };
}

/**
 * The variables that send a subscription CLI through the proxy.
 *
 * `NODE_EXTRA_CA_CERTS` is replaced, not appended: the worker's own value names
 * a file the provider uid cannot read, and `NODE_EXTRA_CA_CERTS` /
 * `CODEX_CA_CERTIFICATE` are additive on top of public roots. `SSL_CERT_FILE`
 * is deliberately not set because `caCertificateFile` holds only the single
 * name-constrained gateway CA, not the OS root bundle, so replacing the
 * OpenSSL/rustls root store would reject blind-tunneled HTTPS hosts such as
 * `auth.openai.com` and `api.github.com`.
 */
export function agentLlmProxyEnvironment(
  provider: ProxyRoutedProvider,
  route: AgentLlmProxyRoute,
  inheritedNoProxy: string | undefined,
): Record<string, string> {
  const bypass = new Set<string>(AGENT_PROXY_BYPASS);
  for (const entry of inheritedNoProxy?.split(",") ?? []) {
    const host = entry.trim();
    if (host !== "") bypass.add(host);
  }
  return {
    HTTPS_PROXY: route.url,
    NO_PROXY: [...bypass].join(","),
    NODE_EXTRA_CA_CERTS: route.caCertificateFile,
    ...(provider === "codex"
      ? { CODEX_CA_CERTIFICATE: route.caCertificateFile }
      : {}),
  };
}

/**
 * A durable chat's provider environment, sending both Claude Code and Codex
 * subscription chats through the proxy when the worker defines a route. Read
 * before provider admission, so a misconfigured worker fails before claiming
 * the turn.
 */
export async function withAgentLlmProxy(
  provider: string,
  environment: Record<string, string>,
  sourceEnv: SourceEnvironment,
): Promise<Record<string, string>> {
  if (provider !== "claude" && provider !== "codex") return environment;
  const route = await agentLlmProxyRoute(sourceEnv);
  if (route === undefined) return environment;
  return {
    ...environment,
    ...agentLlmProxyEnvironment(provider, route, environment["NO_PROXY"]),
  };
}
