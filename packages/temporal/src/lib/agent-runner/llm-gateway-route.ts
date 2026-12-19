import { providerCredentialsFromEnv } from "@shepherdjerred/llm-runtime";
import {
  requireOpenAiWorkloadKey,
  type OpenAiWorkload,
} from "#shared/agent/openai-workload-credentials.ts";
import type { ClaudeLlmProxyRoute, CodexApiAuth } from "./contract.ts";

type SourceEnvironment = Readonly<Record<string, string | undefined>>;

/**
 * The gateway caller for every provider subprocess the agent runner launches.
 * The worker's own `LLM_GATEWAY_CALLER` names the poller's in-process model
 * calls; coding-agent turns are attributed separately, by job.
 */
export const AGENT_RUNNER_GATEWAY_CALLER = "temporal-agent-runner";

/** Proxy URL (`http://<caller-host>@host:port`) for the Claude Code CLI. */
export const AGENT_LLM_PROXY_URL_ENV = "AGENT_LLM_PROXY_URL";
/** Public gateway CA the Claude Code CLI trusts for intercepted hosts. */
export const AGENT_LLM_PROXY_CA_FILE_ENV = "AGENT_LLM_PROXY_CA_FILE";

/**
 * Hosts the Claude CLI reaches directly: loopback and in-cluster Services.
 * The proxy only ever sees public HTTPS.
 */
const CLAUDE_PROXY_BYPASS = [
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
  const { gateway } = providerCredentialsFromEnv(env);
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

function configured(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed === undefined || trimmed === "" ? undefined : trimmed;
}

/** Read the Claude CLI's gateway proxy route; both variables or neither. */
export function claudeLlmProxyRoute(
  env: SourceEnvironment = Bun.env,
): ClaudeLlmProxyRoute | undefined {
  const url = configured(env[AGENT_LLM_PROXY_URL_ENV]);
  const caCertificateFile = configured(env[AGENT_LLM_PROXY_CA_FILE_ENV]);
  if (url === undefined && caCertificateFile === undefined) return undefined;
  if (url === undefined || caCertificateFile === undefined) {
    const missing =
      url === undefined ? AGENT_LLM_PROXY_URL_ENV : AGENT_LLM_PROXY_CA_FILE_ENV;
    throw new Error(
      `The Claude LLM proxy route is partially configured; missing ${missing}`,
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
  return { url, caCertificateFile };
}

/**
 * The proxy route as spreadable Claude turn input, read before provider
 * admission so a misconfigured worker fails before it claims the turn. Codex
 * chats sign in with ChatGPT and never take the route.
 */
export function claudeLlmProxyInput(
  config: { readonly provider: string },
  env: SourceEnvironment = Bun.env,
): { llmProxy?: ClaudeLlmProxyRoute } {
  if (config.provider !== "claude") return {};
  const llmProxy = claudeLlmProxyRoute(env);
  return llmProxy === undefined ? {} : { llmProxy };
}

/**
 * The variables that send the Claude CLI through the proxy. `NODE_EXTRA_CA_CERTS`
 * is replaced, not appended: the CLI needs only the public roots plus the
 * gateway CA, and the worker's own value names a file the provider uid cannot
 * read.
 */
export function claudeLlmProxyEnvironment(
  route: ClaudeLlmProxyRoute,
  inheritedNoProxy: string | undefined,
): Record<string, string> {
  const bypass = new Set<string>(CLAUDE_PROXY_BYPASS);
  for (const entry of inheritedNoProxy?.split(",") ?? []) {
    const host = entry.trim();
    if (host !== "") bypass.add(host);
  }
  return {
    HTTPS_PROXY: route.url,
    NO_PROXY: [...bypass].join(","),
    NODE_EXTRA_CA_CERTS: route.caCertificateFile,
  };
}
