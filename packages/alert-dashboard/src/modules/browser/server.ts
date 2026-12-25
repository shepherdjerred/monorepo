import type { ServerModule } from "#server/platform/module";
import {
  createAuthenticatedProxyModule,
  createHubOperatorCheck,
  resolveHubUpstreamConfig,
  type HubOperatorCheck,
  type HubProxyUpstreamConfig,
  type ResolvedHubUpstream,
} from "#server/platform/upstream-proxy";

const ALLOWED_READ_PROCEDURES: ReadonlySet<string> = new Set([
  "health",
  "status",
  "fleet.overview",
  "sessions.list",
  "profiles.list",
  "tabs.list",
  "reports.list",
  "reports.get",
]);

const ALLOWED_WRITE_PROCEDURES: ReadonlySet<string> = new Set([
  "sessions.revoke",
  "tabs.close",
  "profiles.start",
  "profiles.stop",
  "doctor",
  "reap",
]);

export type BrowserUpstreamEnv = {
  readonly BROWSER_INTERNAL_URL?: string | undefined;
  readonly BROWSER_HUB_TOKEN?: string | undefined;
  readonly BROWSER_INGRESS_IDENTITY_DIR?: string | undefined;
  readonly BROWSER_OPERATOR_LOGINS?: string | undefined;
  readonly AGENTS_INGRESS_IDENTITY_DIR?: string | undefined;
  readonly AGENTS_OPERATOR_LOGINS?: string | undefined;
};

/**
 * Resolves Browser upstream settings, falling back to `AGENTS_*` for
 * ingress identity directory and operator logins.
 */
export function resolveBrowserUpstreamConfig(
  env: BrowserUpstreamEnv,
): ResolvedHubUpstream | null {
  return resolveHubUpstreamConfig({
    origin: env.BROWSER_INTERNAL_URL,
    token: env.BROWSER_HUB_TOKEN,
    identityDirectory:
      env.BROWSER_INGRESS_IDENTITY_DIR ?? env.AGENTS_INGRESS_IDENTITY_DIR,
    operatorLogins: env.BROWSER_OPERATOR_LOGINS ?? env.AGENTS_OPERATOR_LOGINS,
  });
}

export function createBrowserOperatorCheck(options: {
  readonly identityDirectory: string;
  readonly operatorLogins: readonly string[];
  readonly peerAddress: (request: Request) => string | null;
}): HubOperatorCheck {
  return createHubOperatorCheck(options);
}

function isAllowedTrpcPath(
  path: string,
  allowed: ReadonlySet<string>,
): boolean {
  if (!path.startsWith("/trpc/")) return false;
  const procedures = path.slice("/trpc/".length);
  if (procedures.length === 0 || procedures.includes("/")) return false;
  return procedures.split(",").every((procedure) => allowed.has(procedure));
}

export function createBrowserServerModule(
  config: HubProxyUpstreamConfig | null,
): ServerModule {
  return createAuthenticatedProxyModule({
    id: "browsers",
    displayName: "Browsers",
    apiPrefix: "/api/browsers",
    routePattern: "/trpc/*",
    isAllowedPath: (path) => isAllowedTrpcPath(path, ALLOWED_READ_PROCEDURES),
    isAllowedPostPath: (path) =>
      isAllowedTrpcPath(path, ALLOWED_WRITE_PROCEDURES),
    // Doctor and profile starts launch Chromium; reads only report state, so an
    // unreachable service should show as an error rather than a long load.
    timeoutMs: 30_000,
    readTimeoutMs: 5000,
    config,
  });
}
