import path from "node:path";
import { embeddedToolkitBuildStamp } from "#lib/version/staleness.ts";
import {
  DEFAULT_CACHE_TTL_SECONDS,
  liveCredentialCache,
} from "#lib/credential-cache.ts";
import { flushCredentialCache } from "#lib/credential-overrides.ts";
import {
  resolveCredentialValues,
  type CredentialDeps,
} from "#lib/credentials.ts";
import { isTrustedGatewayOrigin } from "./gateway-origin.ts";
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
const TOKEN_NAME = "LLM_GATEWAY_FLEET_HEARTBEAT_TOKEN";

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
  /** What went wrong, for a log. It varies between equal failures. */
  readonly detail?: string | undefined;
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
 * Reports workstation LLM proxy parity state to the gateway.
 * Fail-open by contract: other origins, redirects, missing tokens, non-2xx
 * statuses, timeouts, and network failures never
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
  const endpoint = `${DEFAULT_GATEWAY_ADMIN_URL}/internal/v1/fleet/heartbeat`;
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
  } catch (error: unknown) {
    const timedOut = error instanceof Error && error.name === "TimeoutError";
    return { sent: false, reason: timedOut ? "timeout" : "network_error" };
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
  readonly heartbeatToken?: string | undefined;
  readonly credentialDeps?: CredentialDeps | undefined;
  /** Gives up on the report, and ends a credential lookup that hangs. */
  readonly signal?: AbortSignal | undefined;
  readonly heartbeatDeadlineMs?: number | undefined;
  /** How long the gateway may take to answer. */
  readonly heartbeatTimeoutMs?: number | undefined;
  readonly exit?: ((code: number) => void) | undefined;
};

/**
 * Only the service account can answer this lookup: the broker refuses to start
 * `op` without its token, so no desktop approval prompt can open. The daemon
 * depends on that.
 */
async function resolveHeartbeatToken(
  deps: FleetHeartbeatDeps,
): Promise<string> {
  if (deps.heartbeatToken !== undefined) return deps.heartbeatToken;
  if (deps.env !== undefined) return deps.env[TOKEN_NAME] ?? "";
  const resolved = await resolveCredentialValues([TOKEN_NAME], {
    ...deps.credentialDeps,
    signal: deps.signal,
  });
  return resolved[TOKEN_NAME] ?? "";
}

/** Whether a cached token was dropped, so that the next lookup is a fresh one. */
async function dropCachedToken(deps: FleetHeartbeatDeps): Promise<boolean> {
  if (deps.heartbeatToken !== undefined || deps.env !== undefined) return false;
  const cache =
    deps.credentialDeps?.cache === undefined
      ? liveCredentialCache(DEFAULT_CACHE_TTL_SECONDS)
      : deps.credentialDeps.cache;
  if (cache === null) return false;
  const flushed = await flushCredentialCache([TOKEN_NAME], {
    cache,
    configPath: deps.credentialDeps?.configPath,
  });
  return flushed.length > 0;
}

/**
 * Sends the heartbeat within one overall deadline. The credential lookup can
 * hang on a slow `op` child, which would also keep this process alive, so a
 * missed deadline ends the process: sync-ca has already done its work. Never
 * call this from a process that must go on; use {@link emitFleetHeartbeat}.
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
    emitFleetHeartbeat(paths, adminUrlOverride, deps),
    deadline.promise,
  ]);
  clearTimeout(timer);
  if (outcome !== "timeout") return;
  if (deps.exit === undefined) process.exit(0);
  deps.exit(0);
}

/** Collects and sends one heartbeat. It never rejects and never exits. */
export async function emitFleetHeartbeat(
  paths: GatewayProxyPaths,
  adminUrlOverride: string | undefined,
  deps: FleetHeartbeatDeps,
): Promise<FleetHeartbeatResult> {
  try {
    const status = await gatewayProxyStatus({ paths, env: deps.env });
    const adminUrl = adminUrlOverride ?? status.adminUrl;
    if (!isTrustedGatewayOrigin(adminUrl)) {
      return { sent: false, reason: "untrusted_origin" };
    }
    const payload: FleetHeartbeatPayload = {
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
    };
    const attempt = async (): Promise<FleetHeartbeatResult> => {
      let token: string;
      try {
        token = await resolveHeartbeatToken(deps);
      } catch (error: unknown) {
        return { sent: false, reason: "no_token", detail: messageOf(error) };
      }
      return sendFleetHeartbeat({
        adminUrl,
        token,
        payload,
        fetchImpl: deps.fetchImpl,
        timeoutMs: deps.heartbeatTimeoutMs,
      });
    };
    const first = await attempt();
    // After a rotation the cached token would be refused for up to a day, so
    // read it again and retry, once. Without a cache there is nothing to renew.
    return first.status === 401 &&
      deps.signal?.aborted !== true &&
      (await dropCachedToken(deps))
      ? await attempt()
      : first;
  } catch (error: unknown) {
    return { sent: false, reason: "internal_error", detail: messageOf(error) };
  }
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
