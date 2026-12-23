import { authenticate } from "@shepherdjerred/flags/auth.ts";
import {
  createProjectedFlagsKubernetesReader,
  createTrustedTailscaleProxyAddresses,
  type TailscaleIngressIdentity,
} from "@shepherdjerred/flags/ingress-proxy.ts";
import type { Context } from "hono";

import type { ServerModule } from "#server/platform/module";

const BASE_HUB_INGRESS: Omit<TailscaleIngressIdentity, "directory"> = {
  namespace: "alert-dashboard",
  name: "alert-dashboard-alert-dashboard-hub-ingress-ingress",
  proxyNamespace: "tailscale",
  serviceName: "alert-dashboard-alert-dashboard-service",
  port: 7341,
  host: "hub",
  parentLabels: {
    "tailscale.com/managed": "true",
    "tailscale.com/parent-resource-type": "ingress",
    "tailscale.com/parent-resource-ns": "alert-dashboard",
    "tailscale.com/parent-resource":
      "alert-dashboard-alert-dashboard-hub-ingress-ingress",
  },
};

const PRIVATE_HEADERS = {
  "cache-control": "no-store",
  "x-content-type-options": "nosniff",
};

export type HubOperatorCheck = (request: Request) => Promise<{
  readonly status: 401 | 403 | 503;
  readonly error: string;
} | null>;

export type ResolvedHubUpstream = {
  readonly origin: string;
  readonly token: string;
  readonly identityDirectory: string;
  readonly operatorLogins: readonly string[];
};

export type HubUpstreamConfigCandidate = {
  readonly origin?: string | undefined;
  readonly token?: string | undefined;
  readonly identityDirectory?: string | undefined;
  readonly operatorLogins?: string | undefined;
};

export type HubProxyUpstreamConfig = {
  readonly origin: string;
  readonly token: string;
  readonly authorize: HubOperatorCheck;
  readonly fetch?: (url: URL, request: RequestInit) => Promise<Response>;
};

export function resolveHubUpstreamConfig(
  primary: HubUpstreamConfigCandidate,
  fallback?: HubUpstreamConfigCandidate,
): ResolvedHubUpstream | null {
  const origin = primary.origin ?? fallback?.origin;
  const token = primary.token ?? fallback?.token;
  const identityDirectory =
    primary.identityDirectory ?? fallback?.identityDirectory;
  const rawLogins = primary.operatorLogins ?? fallback?.operatorLogins;
  if (
    origin === undefined ||
    token === undefined ||
    identityDirectory === undefined ||
    rawLogins === undefined
  ) {
    return null;
  }
  const operatorLogins = rawLogins
    .split(",")
    .map((login) => login.trim())
    .filter((login) => login !== "");
  return operatorLogins.length === 0
    ? null
    : { origin, token, identityDirectory, operatorLogins };
}

export function createHubOperatorCheck(options: {
  readonly identityDirectory: string;
  readonly operatorLogins: readonly string[];
  readonly peerAddress: (request: Request) => string | null;
}): HubOperatorCheck {
  const trustedProxyAddresses = createTrustedTailscaleProxyAddresses(
    { ...BASE_HUB_INGRESS, directory: options.identityDirectory },
    createProjectedFlagsKubernetesReader(
      options.identityDirectory,
      undefined,
      "alert-dashboard",
    ),
  );
  return async (request) => {
    const principal = await authenticate(
      request,
      options.peerAddress(request),
      {
        machineToken: undefined,
        operatorLogins: options.operatorLogins,
        trustedProxyAddresses,
        publicOrigin: new URL(request.url).origin,
      },
    );
    return "status" in principal ? principal : null;
  };
}

export function createAuthenticatedProxyModule(options: {
  readonly id: string;
  readonly displayName: string;
  readonly apiPrefix: string;
  readonly routePattern: string;
  readonly isAllowedPath: (path: string) => boolean;
  readonly beforeForward?:
    | ((path: string) => Promise<{
        readonly status: 403 | 503;
        readonly error: string;
      } | null>)
    | undefined;
  readonly config: HubProxyUpstreamConfig | null;
}): ServerModule {
  const {
    id,
    displayName,
    apiPrefix,
    routePattern,
    isAllowedPath,
    beforeForward,
    config,
  } = options;
  const requestUpstream = config?.fetch ?? globalThis.fetch;
  const origin = config === null ? null : new URL(config.origin).origin;

  return {
    id,
    ready: async () => {
      if (origin === null) return false;
      try {
        const response = await requestUpstream(new URL("/healthz", origin), {
          signal: AbortSignal.timeout(3000),
          redirect: "error",
        });
        await response.body?.cancel();
        return response.ok;
      } catch {
        return false;
      }
    },
    register(app) {
      app.get(routePattern, async (context: Context) => {
        const path = context.req.path.slice(apiPrefix.length);
        if (!isAllowedPath(path)) {
          return context.json({ error: "Not found" }, 404, PRIVATE_HEADERS);
        }
        if (config === null || origin === null) {
          return context.json(
            { error: `${displayName} has not been configured in Hub` },
            503,
            PRIVATE_HEADERS,
          );
        }
        const failure = await config.authorize(context.req.raw);
        if (failure !== null) {
          return context.json(
            { error: failure.error },
            failure.status,
            PRIVATE_HEADERS,
          );
        }
        const blocked =
          beforeForward === undefined ? null : await beforeForward(path);
        if (blocked !== null) {
          return context.json(
            { error: blocked.error },
            blocked.status,
            PRIVATE_HEADERS,
          );
        }
        const target = new URL(path, origin);
        target.search = new URL(context.req.url).search;
        try {
          const upstream = await requestUpstream(target, {
            method: "GET",
            redirect: "error",
            signal: AbortSignal.any([
              context.req.raw.signal,
              AbortSignal.timeout(15_000),
            ]),
            headers: {
              accept: "application/json",
              authorization: `Bearer ${config.token}`,
            },
          });
          if (
            (upstream.status !== 200 &&
              upstream.status !== 400 &&
              upstream.status !== 404 &&
              upstream.status !== 503) ||
            upstream.headers
              .get("content-type")
              ?.startsWith("application/json") !== true
          ) {
            await upstream.body?.cancel();
            throw new Error(`Unexpected ${displayName} response`);
          }
          return new Response(upstream.body, {
            status: upstream.status,
            headers: { ...PRIVATE_HEADERS, "content-type": "application/json" },
          });
        } catch {
          return context.json(
            { error: `${displayName} is currently unavailable` },
            502,
            PRIVATE_HEADERS,
          );
        }
      });
    },
  };
}
