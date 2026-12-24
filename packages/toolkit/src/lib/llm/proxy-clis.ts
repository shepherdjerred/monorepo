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
