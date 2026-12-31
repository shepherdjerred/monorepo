import type { TailscaleIngressIdentity } from "@shepherdjerred/console-server";
import { authenticate } from "@shepherdjerred/flags/auth.ts";
import {
  createProjectedFlagsKubernetesReader,
  createTrustedTailscaleProxyAddresses,
} from "@shepherdjerred/flags/ingress-proxy.ts";
import type { Context } from "hono";
import { bodyLimit } from "hono/body-limit";

import { reportRequestFailure } from "#server/platform/error-reports";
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

const ALLOWED_UPSTREAM_STATUSES: ReadonlySet<number> = new Set([
  // 207 is a tRPC batch whose procedures ended with different statuses.
  200, 207, 400, 403, 404, 503,
]);

function isAcceptableUpstreamJson(upstream: Response): boolean {
  return (
    ALLOWED_UPSTREAM_STATUSES.has(upstream.status) &&
    upstream.headers.get("content-type")?.startsWith("application/json") ===
      true
  );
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
  readonly isAllowedPostPath?: (path: string) => boolean;
  readonly postMaxBodyBytes?: number;
  readonly timeoutMs?: number;
  /** Deadline for GET reads; `timeoutMs` when omitted. */
  readonly readTimeoutMs?: number;
  readonly config: HubProxyUpstreamConfig | null;
}): ServerModule {
  const {
    id,
    displayName,
    apiPrefix,
    routePattern,
    isAllowedPath,
    beforeForward,
    isAllowedPostPath,
    postMaxBodyBytes = 64 * 1024,
    timeoutMs = 15_000,
    readTimeoutMs = timeoutMs,
    config,
  } = options;
  const requestUpstream = config?.fetch ?? globalThis.fetch;
  const origin = config === null ? null : new URL(config.origin).origin;

  async function refuse(
    context: Context,
    allow: (path: string) => boolean,
  ): Promise<Response | null> {
    const path = context.req.path.slice(apiPrefix.length);
    if (!allow(path)) {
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
    return null;
  }

  async function forward(
    context: Context,
    method: "GET" | "POST",
    body?: string,
  ): Promise<Response> {
    if (config === null || origin === null) {
      throw new Error(`${displayName} forwarded without a configuration`);
    }
    const path = context.req.path.slice(apiPrefix.length);
    const target = new URL(path, origin);
    target.search = new URL(context.req.url).search;
    const headers: Record<string, string> = {
      accept: "application/json",
      authorization: `Bearer ${config.token}`,
      ...(method === "POST" ? { "content-type": "application/json" } : {}),
    };
    try {
      const upstream = await requestUpstream(target, {
        method,
        redirect: "error",
        signal: AbortSignal.any([
          context.req.raw.signal,
          AbortSignal.timeout(method === "GET" ? readTimeoutMs : timeoutMs),
        ]),
        headers,
        ...(body === undefined ? {} : { body }),
      });
      if (!isAcceptableUpstreamJson(upstream)) {
        await upstream.body?.cancel();
        throw new Error(
          `Unexpected ${displayName} response: HTTP ${String(upstream.status)}`,
        );
      }
      if (upstream.status >= 500) {
        reportRequestFailure(
          context,
          new Error(`${displayName} answered HTTP ${String(upstream.status)}`),
          { module: id, upstream: displayName, upstreamPath: path },
        );
      }
      return new Response(upstream.body, {
        status: upstream.status,
        headers: { ...PRIVATE_HEADERS, "content-type": "application/json" },
      });
    } catch (error) {
      reportRequestFailure(context, error, {
        module: id,
        upstream: displayName,
        upstreamPath: path,
      });
      return context.json(
        { error: `${displayName} is currently unavailable` },
        502,
        PRIVATE_HEADERS,
      );
    }
  }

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
      app.get(
        routePattern,
        async (context: Context) =>
          (await refuse(context, isAllowedPath)) ?? forward(context, "GET"),
      );
      if (isAllowedPostPath !== undefined) {
        const writeLimit = bodyLimit({
          maxSize: postMaxBodyBytes,
          onError: (context) =>
            context.json({ error: "Payload too large" }, 413, PRIVATE_HEADERS),
        });
        app.post(
          routePattern,
          // Authorize first: bodyLimit replaces the raw request when the body
          // has no declared length, and the peer address is keyed to the
          // original.
          async (context, next) => {
            const refusal = await refuse(context, isAllowedPostPath);
            if (refusal !== null) return refusal;
            await next();
            return;
          },
          writeLimit,
          async (context: Context) =>
            forward(context, "POST", await context.req.text()),
        );
      }
    },
  };
}
