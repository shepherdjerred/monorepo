import { X509Certificate } from "node:crypto";
import { chmod, mkdir, rename, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { normalizeMachineId } from "@shepherdjerred/agent-identity/detect";
import { z } from "zod";

export const DEFAULT_GATEWAY_PROXY_URL =
  "http://llm-proxy.tailnet-1a49.ts.net:8080";
export const DEFAULT_GATEWAY_ADMIN_URL =
  "https://llm-gateway.tailnet-1a49.ts.net";
export const GATEWAY_NO_PROXY = "localhost,127.0.0.1,::1,.tailnet-1a49.ts.net";
/**
 * The proxy records the Basic `Proxy-Authorization` username as `caller_host`
 * and ignores the password. Python `urllib` and `requests` send that header
 * only when the proxy URL also has a password, so every client gets this
 * placeholder.
 */
export const GATEWAY_PROXY_CALLER_PASSWORD = "x";

const GATEWAY_PROXY_CLIS = [
  "claude",
  "codex",
  "grok",
  "agy",
  "muse",
  "kimi",
  "cursor-agent",
] as const;

export const GatewayProxyCliSchema = z.enum(GATEWAY_PROXY_CLIS);
type GatewayProxyCliName = z.infer<typeof GatewayProxyCliSchema>;

export const GatewayProxyEnvFormatSchema = z.enum([
  "sh",
  "fish",
  "powershell",
  "json",
]);
type GatewayProxyEnvFormat = z.infer<typeof GatewayProxyEnvFormatSchema>;

export const HttpUrlSchema = z
  .url()
  .refine(
    (value) => value.startsWith("http://") || value.startsWith("https://"),
    "URL must use http:// or https://",
  );

const GatewayProxyConfigSchema = z.object({
  enabled: z.boolean(),
  proxyUrl: HttpUrlSchema,
  adminUrl: HttpUrlSchema,
});
type GatewayProxyConfig = z.infer<typeof GatewayProxyConfigSchema>;

export type GatewayProxyPaths = {
  readonly home: string;
  readonly root: string;
  readonly configFile: string;
  readonly caCert: string;
  readonly caBundle: string;
};

export type GatewayProxyStatus = {
  readonly configExists: boolean;
  readonly enabled: boolean;
  readonly effectiveEnabled: boolean;
  readonly envOverrideUrl: string | null;
  readonly proxyUrl: string;
  readonly callerHost: string;
  readonly adminUrl: string;
  readonly paths: GatewayProxyPaths;
  readonly ca: {
    readonly certExists: boolean;
    readonly bundleExists: boolean;
    readonly notAfter: string | null;
  };
  readonly supportedClis: readonly GatewayProxyCliName[];
};

function nonEmpty(value: string | undefined): string | undefined {
  return value !== undefined && value.trim().length > 0
    ? value.trim()
    : undefined;
}

/** This device's short hostname as a DNS-label-safe `[a-z0-9-]` tag. */
export function gatewayCallerHost(hostname: string = os.hostname()): string {
  return normalizeMachineId(hostname.trim().split(".")[0] ?? "");
}

/**
 * Tags a proxy URL with `callerHost` as its userinfo so the gateway can
 * attribute CONNECT traffic. A URL that already carries a username is kept.
 */
export function withGatewayCallerHost(
  proxyUrl: string,
  callerHost: string,
): string {
  const url = new URL(proxyUrl);
  if (url.username !== "") return proxyUrl;
  url.username = callerHost;
  url.password = GATEWAY_PROXY_CALLER_PASSWORD;
  const tagged = url.toString();
  return tagged.endsWith("/") && !proxyUrl.endsWith("/")
    ? tagged.slice(0, -1)
    : tagged;
}

export function resolveGatewayProxyPaths(
  options: {
    readonly homeDir?: string | undefined;
    readonly platform?: NodeJS.Platform | undefined;
    readonly env?: Readonly<Record<string, string | undefined>> | undefined;
  } = {},
): GatewayProxyPaths {
  const platform = options.platform ?? process.platform;
  const env = options.env ?? Bun.env;
  const explicitHome = nonEmpty(options.homeDir);
  const home =
    explicitHome ??
    (platform === "win32"
      ? (nonEmpty(env["USERPROFILE"]) ?? nonEmpty(env["HOME"]) ?? os.homedir())
      : (nonEmpty(env["HOME"]) ??
        nonEmpty(env["USERPROFILE"]) ??
        os.homedir()));
  const pathMod = platform === "win32" ? path.win32 : path.posix;
  const root = pathMod.join(home, ".toolkit", "llm-gateway");
  return {
    home,
    root,
    configFile: pathMod.join(root, "config.json"),
    caCert: pathMod.join(root, "ca.pem"),
    caBundle: pathMod.join(root, "ca-bundle.pem"),
  };
}

export async function writeAtomicText(
  target: string,
  contents: string,
): Promise<void> {
  const dir = path.dirname(target);
  await mkdir(dir, { recursive: true });
  if (process.platform !== "win32") {
    await chmod(dir, 0o700);
  }
  const temporary = `${target}.${String(process.pid)}.tmp`;
  await writeFile(temporary, contents, { encoding: "utf8", mode: 0o600 });
  if (process.platform !== "win32") {
    await chmod(temporary, 0o600);
  }
  await rename(temporary, target);
}

export async function readGatewayProxyConfig(
  paths: GatewayProxyPaths,
): Promise<GatewayProxyConfig | null> {
  const file = Bun.file(paths.configFile);
  if (!(await file.exists())) return null;
  const raw: unknown = JSON.parse(await file.text());
  return GatewayProxyConfigSchema.parse(raw);
}

async function writeGatewayProxyConfig(
  paths: GatewayProxyPaths,
  config: GatewayProxyConfig,
): Promise<GatewayProxyConfig> {
  const validated = GatewayProxyConfigSchema.parse(config);
  await writeAtomicText(
    paths.configFile,
    `${JSON.stringify(validated, null, 2)}\n`,
  );
  return validated;
}

export async function enableGatewayProxy(
  options: {
    readonly paths?: GatewayProxyPaths | undefined;
    readonly proxyUrl?: string | undefined;
    readonly adminUrl?: string | undefined;
  } = {},
): Promise<GatewayProxyConfig> {
  const paths = options.paths ?? resolveGatewayProxyPaths();
  const existing = await readGatewayProxyConfig(paths);
  return writeGatewayProxyConfig(paths, {
    enabled: true,
    proxyUrl:
      options.proxyUrl ?? existing?.proxyUrl ?? DEFAULT_GATEWAY_PROXY_URL,
    adminUrl:
      options.adminUrl ?? existing?.adminUrl ?? DEFAULT_GATEWAY_ADMIN_URL,
  });
}

export async function disableGatewayProxy(
  options: { readonly paths?: GatewayProxyPaths | undefined } = {},
): Promise<GatewayProxyConfig> {
  const paths = options.paths ?? resolveGatewayProxyPaths();
  const existing = await readGatewayProxyConfig(paths);
  return writeGatewayProxyConfig(paths, {
    enabled: false,
    proxyUrl: existing?.proxyUrl ?? DEFAULT_GATEWAY_PROXY_URL,
    adminUrl: existing?.adminUrl ?? DEFAULT_GATEWAY_ADMIN_URL,
  });
}

export async function resolveEffectiveGatewayProxy(
  options: {
    readonly paths?: GatewayProxyPaths | undefined;
    readonly env?: Readonly<Record<string, string | undefined>> | undefined;
  } = {},
): Promise<{
  readonly enabled: boolean;
  readonly proxyUrl: string;
  readonly adminUrl: string;
  readonly envOverrideUrl: string | null;
  readonly config: GatewayProxyConfig | null;
}> {
  const paths = options.paths ?? resolveGatewayProxyPaths({ env: options.env });
  const env = options.env ?? Bun.env;
  const config = await readGatewayProxyConfig(paths);
  const envOverrideUrl = nonEmpty(env["LLM_GATEWAY_PROXY_URL"]) ?? null;
  const proxyUrl =
    envOverrideUrl ?? config?.proxyUrl ?? DEFAULT_GATEWAY_PROXY_URL;
  if (envOverrideUrl !== null) {
    HttpUrlSchema.parse(envOverrideUrl);
  }
  return {
    enabled: envOverrideUrl !== null || (config?.enabled ?? false),
    proxyUrl,
    adminUrl: config?.adminUrl ?? DEFAULT_GATEWAY_ADMIN_URL,
    envOverrideUrl,
    config,
  };
}

function parseNotAfter(pem: string): string | null {
  try {
    const cert = new X509Certificate(pem);
    return new Date(cert.validTo).toISOString();
  } catch {
    return null;
  }
}

export async function gatewayProxyStatus(
  options: {
    readonly paths?: GatewayProxyPaths | undefined;
    readonly env?: Readonly<Record<string, string | undefined>> | undefined;
    readonly callerHost?: string | undefined;
  } = {},
): Promise<GatewayProxyStatus> {
  const paths = options.paths ?? resolveGatewayProxyPaths({ env: options.env });
  const effective = await resolveEffectiveGatewayProxy({
    paths,
    env: options.env,
  });
  const certFile = Bun.file(paths.caCert);
  const certExists = await certFile.exists();
  const bundleExists = await Bun.file(paths.caBundle).exists();
  const notAfter = certExists ? parseNotAfter(await certFile.text()) : null;
  return {
    configExists: effective.config !== null,
    enabled: effective.config?.enabled ?? false,
    effectiveEnabled: effective.enabled,
    envOverrideUrl: effective.envOverrideUrl,
    proxyUrl: effective.proxyUrl,
    callerHost: decodeURIComponent(
      new URL(
        withGatewayCallerHost(
          effective.proxyUrl,
          options.callerHost ?? gatewayCallerHost(),
        ),
      ).username,
    ),
    adminUrl: effective.adminUrl,
    paths,
    ca: { certExists, bundleExists, notAfter },
    supportedClis: GATEWAY_PROXY_CLIS,
  };
}

export function requiredTrustFileForCli(
  cli: GatewayProxyCliName,
  paths: GatewayProxyPaths,
): string {
  switch (cli) {
    case "grok":
    case "agy":
    case "muse":
      return paths.caBundle;
    case "claude":
    case "kimi":
    case "codex":
    case "cursor-agent":
      return paths.caCert;
  }
}

export function buildGatewayProxyEnv(
  cli: GatewayProxyCliName,
  options: {
    readonly proxyUrl?: string | undefined;
    readonly callerHost?: string | undefined;
    readonly noProxy?: string | undefined;
    readonly paths?: GatewayProxyPaths | undefined;
    readonly homeDir?: string | undefined;
    readonly platform?: NodeJS.Platform | undefined;
    readonly env?: Readonly<Record<string, string | undefined>> | undefined;
  } = {},
): Record<string, string> {
  const paths =
    options.paths ??
    resolveGatewayProxyPaths({
      homeDir: options.homeDir,
      platform: options.platform,
      env: options.env,
    });
  const proxyUrl = withGatewayCallerHost(
    HttpUrlSchema.parse(options.proxyUrl ?? DEFAULT_GATEWAY_PROXY_URL),
    options.callerHost ?? gatewayCallerHost(),
  );
  const noProxy = options.noProxy ?? GATEWAY_NO_PROXY;
  const result: Record<string, string> = {
    HTTPS_PROXY: proxyUrl,
    https_proxy: proxyUrl,
    HTTP_PROXY: proxyUrl,
    http_proxy: proxyUrl,
    NO_PROXY: noProxy,
    no_proxy: noProxy,
  };
  switch (cli) {
    case "claude":
      result["NODE_EXTRA_CA_CERTS"] = paths.caCert;
      break;
    case "kimi":
    case "cursor-agent":
      result["NODE_EXTRA_CA_CERTS"] = paths.caCert;
      result["NODE_USE_ENV_PROXY"] = "1";
      break;
    case "codex":
      result["CODEX_CA_CERTIFICATE"] = paths.caCert;
      break;
    case "grok":
    case "agy":
    case "muse":
      result["SSL_CERT_FILE"] = paths.caBundle;
      result["REQUESTS_CA_BUNDLE"] = paths.caBundle;
      break;
  }
  return result;
}

function quoteSh(value: string): string {
  return `'${value.replaceAll("'", String.raw`'\''`)}'`;
}

function quoteFish(value: string): string {
  return `'${value.replaceAll("\\", String.raw`\\`).replaceAll("'", String.raw`\'`)}'`;
}

function quotePowershell(value: string): string {
  return `'${value.replaceAll("'", "''")}'`;
}

export function formatGatewayProxyEnv(
  envVars: Readonly<Record<string, string>>,
  format: GatewayProxyEnvFormat,
): string {
  if (format === "json") {
    return JSON.stringify(envVars, null, 2);
  }
  const entries = Object.entries(envVars);
  if (entries.length === 0) return "";
  switch (format) {
    case "sh":
      return entries
        .map(([key, value]) => `export ${key}=${quoteSh(value)}`)
        .join("\n");
    case "fish":
      return entries
        .map(([key, value]) => `set -gx ${key} ${quoteFish(value)}`)
        .join("\n");
    case "powershell":
      return entries
        .map(([key, value]) => `$env:${key} = ${quotePowershell(value)}`)
        .join("\n");
  }
}
