import path from "node:path";
import { embeddedToolkitBuildStamp } from "#lib/version/staleness.ts";
import { resolveCredentialValues } from "#lib/credentials.ts";
import { GATEWAY_PROXY_CLIS, type GatewayProxyCliName } from "./proxy-clis.ts";
import {
  DEFAULT_GATEWAY_ADMIN_URL,
  gatewayProxyStatus,
  resolveGatewayProxyPaths,
  type GatewayProxyPaths,
} from "./proxy-env.ts";

const DEFAULT_TOOLKIT_VERSION = "0.1.0";
const DEFAULT_HEARTBEAT_TIMEOUT_MS = 3000;
const HEARTBEAT_DEADLINE_MS = 5000;

export type FleetHeartbeatPayload = {
  readonly host: string;
  readonly toolkit_version: string;
  readonly proxy_enabled: boolean;
  readonly ca_not_after: string | null;
  readonly installed_clis: readonly string[];
};

export type FleetHeartbeatResult = {
  readonly sent: boolean;
  readonly status?: number | undefined;
  readonly reason?: string | undefined;
};

export type CliWhichLookup = (cli: string, pathEnv: string) => string | null;

function normalizeDir(dir: string, platform: NodeJS.Platform): string {
  const pathMod = platform === "win32" ? path.win32 : path.posix;
  const normalized = pathMod.normalize(dir.trim()).replace(/[\\/]+$/u, "");
  return platform === "win32" ? normalized.toLowerCase() : normalized;
}

function readPathEnv(
  env: Readonly<Record<string, string | undefined>>,
  platform: NodeJS.Platform,
): string {
  if (platform === "win32") {
    return env["PATH"] ?? env["Path"] ?? "";
  }
  return env["PATH"] ?? "";
}

/**
 * Strips `~/.local/share/agent-bin` from PATH so chezmoi wrapper shims never
 * count as installed upstream CLIs during fleet parity reporting.
 */
export function stripAgentBinFromPath(
  pathEnv: string,
  paths: GatewayProxyPaths,
  platform: NodeJS.Platform = process.platform,
): string {
  const pathMod = platform === "win32" ? path.win32 : path.posix;
  const agentBin = normalizeDir(
    pathMod.join(paths.home, ".local", "share", "agent-bin"),
    platform,
  );
  return pathEnv
    .split(pathMod.delimiter)
    .filter((entry) => {
      const trimmed = entry.trim();
      if (trimmed.length === 0) return false;
      return normalizeDir(trimmed, platform) !== agentBin;
    })
    .join(pathMod.delimiter);
}

const defaultWhichLookup: CliWhichLookup = (cli, pathEnv) =>
  Bun.which(cli, { PATH: pathEnv });

/** Detects which supported gateway-proxied CLIs are genuinely installed. */
export function detectInstalledClis(
  options: {
    readonly platform?: NodeJS.Platform | undefined;
    readonly env?: Readonly<Record<string, string | undefined>> | undefined;
    readonly paths?: GatewayProxyPaths | undefined;
    readonly whichImpl?: CliWhichLookup | undefined;
  } = {},
): readonly GatewayProxyCliName[] {
  const platform = options.platform ?? process.platform;
  const env = options.env ?? Bun.env;
  const paths = options.paths ?? resolveGatewayProxyPaths({ platform, env });
  const filteredPath = stripAgentBinFromPath(
    readPathEnv(env, platform),
    paths,
    platform,
  );
  if (filteredPath.length === 0) return [];
  const which = options.whichImpl ?? defaultWhichLookup;
  const found = new Set<GatewayProxyCliName>();
  for (const cli of GATEWAY_PROXY_CLIS) {
    if (which(cli, filteredPath) !== null) {
      found.add(cli);
    }
  }
  if (!found.has("grok") && which("agent", filteredPath) !== null) {
    found.add("grok");
  }
  return [...found].sort();
}

export function resolveHeartbeatToolkitVersion(
  baseVersion: string = DEFAULT_TOOLKIT_VERSION,
  stamp = embeddedToolkitBuildStamp(),
): string {
  return stamp === null
    ? baseVersion
    : `${baseVersion}+${stamp.commit.slice(0, 7)}`;
}

/**
 * Only the real gateway, over HTTPS, may receive the admin token. `sync-ca
 * --url` and the config file accept any URL, because fetching a CA certificate
 * needs no credential.
 */
export function isTrustedGatewayOrigin(adminUrl: string): boolean {
  return (
    URL.canParse(adminUrl) &&
    new URL(adminUrl).origin === new URL(DEFAULT_GATEWAY_ADMIN_URL).origin
  );
}

/**
 * Reports workstation LLM proxy parity state to the gateway admin endpoint.
 * Fail-open by contract: other origins, redirects, missing tokens, 404
 * (pre-deployment), non-2xx statuses, timeouts, and network failures never
 * throw.
 */
export async function sendFleetHeartbeat(options: {
  readonly adminUrl: string;
  readonly token: string | null | undefined;
  readonly payload: FleetHeartbeatPayload;
  readonly fetchImpl?:
    | ((input: string, init?: RequestInit) => Promise<Response>)
    | undefined;
  readonly timeoutMs?: number | undefined;
}): Promise<FleetHeartbeatResult> {
  if (!isTrustedGatewayOrigin(options.adminUrl)) {
    return { sent: false, reason: "untrusted_origin" };
  }
  const token = options.token?.trim() ?? "";
  if (token.length === 0) {
    return { sent: false, reason: "no_token" };
  }
  const endpoint = `${DEFAULT_GATEWAY_ADMIN_URL}/admin/v1/fleet/heartbeat`;
  const fetchFn =
    options.fetchImpl ??
    ((input: string, init?: RequestInit) => fetch(input, init));
  try {
    const response = await fetchFn(endpoint, {
      method: "POST",
      redirect: "error",
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
      },
      body: JSON.stringify(options.payload),
      signal: AbortSignal.timeout(
        options.timeoutMs ?? DEFAULT_HEARTBEAT_TIMEOUT_MS,
      ),
    });
    if (!response.ok) {
      return { sent: false, status: response.status, reason: "http_error" };
    }
    return { sent: true, status: response.status };
  } catch {
    return { sent: false, reason: "network_error" };
  }
}

export type FleetHeartbeatDeps = {
  readonly env?: Readonly<Record<string, string | undefined>> | undefined;
  readonly callerHost?: string | undefined;
  readonly platform?: NodeJS.Platform | undefined;
  readonly fetchImpl?:
    | ((input: string, init?: RequestInit) => Promise<Response>)
    | undefined;
  readonly whichImpl?: CliWhichLookup | undefined;
  readonly adminToken?: string | undefined;
  readonly heartbeatDeadlineMs?: number | undefined;
  readonly exit?: ((code: number) => void) | undefined;
};

async function resolveOptionalAdminToken(
  deps: FleetHeartbeatDeps,
): Promise<string | null> {
  if (deps.adminToken !== undefined) {
    const trimmed = deps.adminToken.trim();
    return trimmed.length > 0 ? trimmed : null;
  }
  if (deps.env !== undefined) {
    const fromInjected = deps.env["LLM_GATEWAY_ADMIN_TOKEN"]?.trim() ?? "";
    return fromInjected.length > 0 ? fromInjected : null;
  }
  const fromAmbient = Bun.env["LLM_GATEWAY_ADMIN_TOKEN"]?.trim() ?? "";
  if (fromAmbient.length > 0) return fromAmbient;
  try {
    const resolved = await resolveCredentialValues(["LLM_GATEWAY_ADMIN_TOKEN"]);
    const token = resolved["LLM_GATEWAY_ADMIN_TOKEN"]?.trim() ?? "";
    return token.length > 0 ? token : null;
  } catch {
    return null;
  }
}

/**
 * Sends the heartbeat within one overall deadline. The credential lookup can
 * hang on a slow `op` child, which would also keep this process alive, so a
 * missed deadline ends the process: sync-ca has already done its work.
 */
export async function reportFleetHeartbeat(
  paths: GatewayProxyPaths,
  adminUrlOverride: string | undefined,
  deps: FleetHeartbeatDeps,
): Promise<void> {
  const deadline = Promise.withResolvers<"timeout">();
  const timer = setTimeout(() => {
    deadline.resolve("timeout");
  }, deps.heartbeatDeadlineMs ?? HEARTBEAT_DEADLINE_MS);
  const outcome = await Promise.race([
    emitBestEffortFleetHeartbeat(paths, adminUrlOverride, deps),
    deadline.promise,
  ]);
  clearTimeout(timer);
  if (outcome !== "timeout") return;
  if (deps.exit === undefined) process.exit(0);
  deps.exit(0);
}

async function emitBestEffortFleetHeartbeat(
  paths: GatewayProxyPaths,
  adminUrlOverride: string | undefined,
  deps: FleetHeartbeatDeps,
): Promise<void> {
  try {
    const status = await gatewayProxyStatus({ paths, env: deps.env });
    const adminUrl = adminUrlOverride ?? status.adminUrl;
    if (!isTrustedGatewayOrigin(adminUrl)) return;
    const token = await resolveOptionalAdminToken(deps);
    if (token === null) return;
    await sendFleetHeartbeat({
      adminUrl,
      token,
      payload: {
        host: deps.callerHost ?? status.callerHost,
        toolkit_version: resolveHeartbeatToolkitVersion(),
        proxy_enabled: status.effectiveEnabled,
        ca_not_after: status.ca.notAfter,
        installed_clis: detectInstalledClis({
          platform: deps.platform,
          env: deps.env,
          paths,
          whichImpl: deps.whichImpl,
        }),
      },
      fetchImpl: deps.fetchImpl,
    });
  } catch {
    // Heartbeat is strictly fail-open so sync-ca never regresses.
  }
}
