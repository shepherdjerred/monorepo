import os from "node:os";
import { normalizeMachineId } from "@shepherdjerred/agent-identity/detect";

export const GATEWAY_PROXY_FALLBACK_PASSWORD = "x";

const MAX_LAUNCH_ID_LEN = 128;
const MAX_HC_TERMINAL_LEN = 64;
const MAX_AGENT_KEY_LEN = 160;

const SAFE_ID_RE = /^[\w.:-]+$/u;
const SAFE_TERMINAL_RE = /^[\w/:-]+$/u;

export type GatewayProxyAttribution = {
  readonly launchId?: string | undefined;
  readonly terminalId?: string | undefined;
  readonly agentKey?: string | undefined;
};

function trimmedNonEmpty(value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function isValidLaunchId(value: string): boolean {
  return value.length <= MAX_LAUNCH_ID_LEN && SAFE_ID_RE.test(value);
}

function isValidTerminalId(value: string): boolean {
  return value.length <= MAX_HC_TERMINAL_LEN && SAFE_TERMINAL_RE.test(value);
}

function isValidAgentKey(value: string): boolean {
  return value.length <= MAX_AGENT_KEY_LEN && SAFE_ID_RE.test(value);
}

function encodeV1TokenValue(value: string): string {
  return value.replaceAll(".", "%2E");
}

/** Normalized lowercase machine ID derived from the host's short hostname. */
export function gatewayCallerHost(hostname: string = os.hostname()): string {
  const short = hostname.trim().split(".")[0] ?? "";
  try {
    return normalizeMachineId(short);
  } catch {
    return "unknown";
  }
}

/**
 * Builds the `Proxy-Authorization` Basic password consumed by
 * `packages/llm-gateway/src/attribution.rs` (`extract_caller_identity_from_proxy_auth`).
 * Falls back to `"x"` when no valid attribution tokens are present.
 */
export function buildProxyAuthPassword(
  cli: string,
  attribution: GatewayProxyAttribution = {},
): string {
  const tokens: string[] = [];
  const launchId = trimmedNonEmpty(attribution.launchId);
  if (launchId !== undefined && isValidLaunchId(launchId)) {
    tokens.push(`lid=${encodeV1TokenValue(launchId)}`);
  }
  const terminalId = trimmedNonEmpty(attribution.terminalId);
  if (terminalId !== undefined && isValidTerminalId(terminalId)) {
    tokens.push(`tid=${encodeV1TokenValue(terminalId)}`);
  }
  const agentKey = trimmedNonEmpty(attribution.agentKey);
  if (agentKey !== undefined && isValidAgentKey(agentKey)) {
    tokens.push(`ak=${encodeV1TokenValue(agentKey)}`);
  }
  if (tokens.length === 0) return GATEWAY_PROXY_FALLBACK_PASSWORD;
  tokens.push(`cli=${cli}`);
  return `v1.${tokens.join(".")}`;
}

/**
 * Embeds caller host username and v1 attribution password into a forward proxy
 * URL so HTTP clients emit `Proxy-Authorization: Basic ...` on CONNECT.
 */
export function withGatewayProxyAuth(
  proxyUrl: string,
  options: GatewayProxyAttribution & {
    readonly cli: string;
    readonly callerHost?: string | undefined;
  },
): string {
  const url = new URL(proxyUrl);
  if (url.username === "") {
    url.username = trimmedNonEmpty(options.callerHost) ?? gatewayCallerHost();
  }
  const password = buildProxyAuthPassword(options.cli, options);
  if (password !== GATEWAY_PROXY_FALLBACK_PASSWORD) {
    // WHATWG URL.password does not escape `%`, so pre-encode `%` to `%25` to
    // preserve `%2E` across the client's URL-decoding pass before Basic base64.
    url.password = password.replaceAll("%", "%25");
  } else if (url.password === "") {
    url.password = GATEWAY_PROXY_FALLBACK_PASSWORD;
  }
  const formatted = url.toString();
  return formatted.endsWith("/") && !proxyUrl.endsWith("/")
    ? formatted.slice(0, -1)
    : formatted;
}
