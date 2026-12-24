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
 * Route the Claude Code CLI through the LLM gateway's CONNECT proxy, which
 * intercepts `api.anthropic.com` to record and attribute subscription traffic
 * and blindly tunnels every other host.
 */
export type ClaudeLlmProxyRoute = {
  /** `http://<caller-host>@<proxy>:<port>`; the username is the trace's host. */
  readonly url: string;
  /** PEM file holding only the gateway's public CA certificate. */
  readonly caCertificateFile: string;
};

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

/** Read the Claude CLI's gateway proxy route; both variables or neither. */
export async function claudeLlmProxyRoute(
  env: SourceEnvironment = Bun.env,
): Promise<ClaudeLlmProxyRoute | undefined> {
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

/**
 * A durable chat's provider environment, with a Claude CLI sent through the
 * proxy when the worker defines a route. Read before provider admission, so a
 * misconfigured worker fails before it claims the turn. Codex chats sign in
 * with ChatGPT and are unchanged.
 */
export async function withClaudeLlmProxy(
  provider: string,
  environment: Record<string, string>,
  sourceEnv: SourceEnvironment,
): Promise<Record<string, string>> {
  const route =
    provider === "claude" ? await claudeLlmProxyRoute(sourceEnv) : undefined;
  if (route === undefined) return environment;
  return {
    ...environment,
    ...claudeLlmProxyEnvironment(route, environment["NO_PROXY"]),
  };
}
