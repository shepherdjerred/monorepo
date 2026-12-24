import { z } from "zod";

export const GATEWAY_PROXY_CLIS = [
  "claude",
  "codex",
  "grok",
  "agy",
  "muse",
  "ant",
  "browser-use",
] as const;

export type GatewayProxyCliName = (typeof GATEWAY_PROXY_CLIS)[number];
export type GatewayProxyCliInput = GatewayProxyCliName | "agent";

type GatewayTrustPaths = {
  readonly caCert: string;
  readonly caBundle: string;
};

export function normalizeGatewayProxyCli(
  cli: GatewayProxyCliInput,
): GatewayProxyCliName {
  return cli === "agent" ? "grok" : cli;
}

export const GatewayProxyCliSchema = z
  .enum([...GATEWAY_PROXY_CLIS, "agent"])
  .transform((value): GatewayProxyCliName => normalizeGatewayProxyCli(value));

export function requiredTrustFilesForCli(
  cli: GatewayProxyCliInput,
  paths: GatewayTrustPaths,
): readonly string[] {
  switch (normalizeGatewayProxyCli(cli)) {
    case "grok":
    case "ant":
    case "browser-use":
      return [paths.caCert, paths.caBundle];
    case "agy":
    case "muse":
      return [paths.caBundle];
    case "claude":
    case "codex":
      return [paths.caCert];
  }
}

/** The only host `ant` calls whose TLS the gateway intercepts. */
const ANT_INTERCEPTED_HOST = "api.anthropic.com";

/**
 * Why a CLI must bypass the proxy on this platform, or null when it can use it.
 *
 * Go programs built before Go 1.27 ignore SSL_CERT_FILE on macOS and Windows
 * and trust only the OS store, so `ant` (Go 1.26) rejects the gateway's
 * certificate. Its base URL cannot point at the gateway instead: that route
 * accepts only gateway virtual keys and replaces the caller's credential.
 * `agy` is Go too, but new enough to honor SSL_CERT_FILE.
 */
export function directCliReason(
  cli: GatewayProxyCliName,
  platform: NodeJS.Platform = process.platform,
): string | null {
  return cli === "ant" && (platform === "darwin" || platform === "win32")
    ? "its Go runtime cannot trust the gateway CA here without an OS trust-store change"
    : null;
}

function proxyHost(url: string | undefined): string | null {
  return url !== undefined && URL.canParse(url) ? new URL(url).host : null;
}

/**
 * Variables for a CLI that must go direct. An agent session exports the proxy to
 * its children, so an `ant` started there needs its host exempted. Any other
 * proxy the caller configured stays in effect.
 */
export function directCliEnv(
  gatewayProxyUrl: string,
  env: Readonly<Record<string, string | undefined>>,
): Record<string, string> {
  const inherited = proxyHost(env["HTTPS_PROXY"] ?? env["https_proxy"]);
  if (inherited === null || inherited !== proxyHost(gatewayProxyUrl)) return {};
  const noProxy = [env["NO_PROXY"] ?? env["no_proxy"], ANT_INTERCEPTED_HOST]
    .filter((entry) => entry !== undefined && entry !== "")
    .join(",");
  return { NO_PROXY: noProxy, no_proxy: noProxy };
}

/** The CLI-scoped CA variables. Nothing is installed in an OS trust store. */
export function gatewayTrustEnv(
  cli: GatewayProxyCliName,
  paths: GatewayTrustPaths,
): Record<string, string> {
  const bundle = {
    SSL_CERT_FILE: paths.caBundle,
    REQUESTS_CA_BUNDLE: paths.caBundle,
  };
  switch (cli) {
    case "claude":
      return { NODE_EXTRA_CA_CERTS: paths.caCert };
    case "codex":
      return { CODEX_CA_CERTIFICATE: paths.caCert };
    case "grok":
      // Grok Build (agent-host 2.0.25+) loads extra roots from
      // GROK_EXTRA_CA_BUNDLE and NODE_EXTRA_CA_CERTS (subject to a size cap
      // and auto-disabling compression only when distinct from SSL_CERT_FILE),
      // while OpenSSL/Python callers still use the full system+gateway bundle.
      return {
        GROK_EXTRA_CA_BUNDLE: paths.caCert,
        NODE_EXTRA_CA_CERTS: paths.caCert,
        ...bundle,
      };
    case "ant":
    case "browser-use":
      return {
        ...bundle,
        CURL_CA_BUNDLE: paths.caBundle,
        NODE_EXTRA_CA_CERTS: paths.caCert,
      };
    case "agy":
    case "muse":
      return bundle;
  }
}
