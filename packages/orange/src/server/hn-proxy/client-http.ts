import {
  detectHnPageError,
  detectHnWriteRejection,
  extractLoggedInUsername,
} from "./html-parser.ts";
import type { HnProxyRateLimiter, LimitDecision } from "./rate-limit.ts";
import { HnProxyError } from "./types.ts";

export const HN_ORIGIN = "https://news.ycombinator.com";
const REQUEST_TIMEOUT_MS = 10_000;
const USER_AGENT = "orange/0.1 (+https://orange.sjer.red)";
const COOKIE_VALUE_PATTERN = /^[\w-]{1,64}&[^\s;]+$/u;

export type MetricCallback =
  | ((action: string, outcome: string) => void)
  | undefined;

export type FetchOutcome = {
  readonly status: number;
  readonly headers: Headers;
  readonly body: string;
};

export type RequestParams = {
  readonly action: string;
  readonly path: string;
  readonly method: "GET" | "POST";
  readonly cookie?: string;
  readonly formBody?: URLSearchParams;
  readonly fallbackUrl: string;
};

export type ProxyRuntime = {
  readonly fetchImpl: typeof fetch;
  readonly onMetric: MetricCallback;
  readonly rateLimiter: HnProxyRateLimiter;
};

export function normalizeCookie(rawCookie: string): string | null {
  const trimmed = rawCookie.trim();
  const value = trimmed.startsWith("user=") ? trimmed.slice(5).trim() : trimmed;
  return COOKIE_VALUE_PATTERN.test(value) ? value : null;
}

export function resolveHnPath(relativePath: string): string {
  return `${HN_ORIGIN}/${relativePath.trim().replace(/^\/+/u, "")}`;
}

export function parseItemIdFromLocation(
  location: string | null,
  excludeId?: number,
): number | null {
  if (location === null || location.length === 0) return null;
  const hashMatch = /#(\d+)$/u.exec(location);
  if (hashMatch?.[1] !== undefined) {
    const hashId = Number.parseInt(hashMatch[1], 10);
    if (hashId !== excludeId && hashId > 0) return hashId;
  }
  try {
    const idParam = new URL(location, HN_ORIGIN).searchParams.get("id");
    if (idParam !== null && /^\d+$/u.test(idParam)) {
      const id = Number.parseInt(idParam, 10);
      if (id !== excludeId && id > 0) return id;
    }
  } catch {
    return null;
  }
  return null;
}

export function assertAllowed(
  runtime: ProxyRuntime,
  decision: LimitDecision,
  meta: {
    readonly action: string;
    readonly outcome: string;
    readonly fallbackUrl: string;
  },
): void {
  if (!decision.allowed) {
    runtime.onMetric?.(meta.action, meta.outcome);
    throw new HnProxyError(
      "HN_RATE_LIMITED",
      "Hacker News rate limit reached; please wait",
      {
        fallbackUrl: meta.fallbackUrl,
        retryAfterSeconds: decision.retryAfterSeconds,
      },
    );
  }
}

export function assertAuthenticatedPage(
  onMetric: MetricCallback,
  outcome: FetchOutcome,
  action: string,
  fallbackUrl: string,
): { readonly username: string; readonly karma: number | null } {
  const expired =
    detectHnPageError(outcome.body, outcome.status) === "session_expired";
  const loggedIn = expired ? null : extractLoggedInUsername(outcome.body);
  if (loggedIn === null) {
    onMetric?.(action, "session_expired");
    throw new HnProxyError(
      "HN_SESSION_EXPIRED",
      "Hacker News session expired",
      { fallbackUrl },
    );
  }
  return loggedIn;
}

export function assertActionSucceeded(
  onMetric: MetricCallback,
  outcome: FetchOutcome,
  action: string,
  fallbackUrl: string,
): void {
  if (detectHnPageError(outcome.body, outcome.status) === "session_expired") {
    onMetric?.(action, "session_expired");
    throw new HnProxyError(
      "HN_SESSION_EXPIRED",
      "Hacker News session expired",
      { fallbackUrl },
    );
  }
  if (outcome.status === 200) {
    const rejection = detectHnWriteRejection(outcome.body);
    if (rejection !== null) {
      onMetric?.(action, "action_unavailable");
      throw new HnProxyError(
        "HN_ACTION_UNAVAILABLE",
        `Hacker News rejected "${action}": ${rejection}`,
        { fallbackUrl },
      );
    }
  }
}

function classifyUpstreamOutcome(
  runtime: ProxyRuntime,
  params: RequestParams,
  response: Response,
  body: string,
): FetchOutcome {
  const detected = detectHnPageError(body, response.status);
  if (detected === "captcha") {
    runtime.rateLimiter.recordUpstreamFailure();
    runtime.onMetric?.(params.action, "captcha");
    throw new HnProxyError(
      "HN_CAPTCHA_REQUIRED",
      "Hacker News requested a CAPTCHA challenge",
      { fallbackUrl: params.fallbackUrl },
    );
  }
  if (detected === "rate_limited") {
    runtime.rateLimiter.recordUpstreamFailure();
    runtime.onMetric?.(params.action, "rate_limited");
    throw new HnProxyError(
      "HN_RATE_LIMITED",
      "Hacker News rate-limited this request",
      { fallbackUrl: params.fallbackUrl, retryAfterSeconds: 60 },
    );
  }
  if (response.status >= 500) {
    runtime.rateLimiter.releaseHalfOpenProbe();
    runtime.onMetric?.(params.action, "upstream_5xx");
    throw new HnProxyError(
      "HN_UPSTREAM_ERROR",
      `Hacker News returned HTTP ${String(response.status)}`,
      { fallbackUrl: params.fallbackUrl },
    );
  }
  runtime.rateLimiter.recordSuccess();
  return { status: response.status, headers: response.headers, body };
}

export async function requestHn(
  runtime: ProxyRuntime,
  params: RequestParams,
): Promise<FetchOutcome> {
  assertAllowed(runtime, runtime.rateLimiter.checkCircuit(), {
    action: params.action,
    outcome: "circuit_open",
    fallbackUrl: params.fallbackUrl,
  });
  const token = runtime.rateLimiter.consumeGlobalToken();
  if (!token.allowed) {
    runtime.rateLimiter.releaseHalfOpenProbe();
    assertAllowed(runtime, token, {
      action: params.action,
      outcome: "global_rate_limited",
      fallbackUrl: params.fallbackUrl,
    });
  }
  return runtime.rateLimiter.withGlobalSlot(async () => {
    const headers = new Headers({ "User-Agent": USER_AGENT });
    if (params.cookie !== undefined) {
      headers.set("Cookie", `user=${params.cookie}`);
    }
    if (params.formBody !== undefined) {
      headers.set("Content-Type", "application/x-www-form-urlencoded");
    }
    const controller = new AbortController();
    const timer = setTimeout(() => {
      controller.abort();
    }, REQUEST_TIMEOUT_MS);
    let response: Response;
    let body: string;
    try {
      const init: RequestInit = {
        method: params.method,
        headers,
        redirect: "manual",
        signal: controller.signal,
        ...(params.formBody === undefined
          ? {}
          : { body: params.formBody.toString() }),
      };
      response = await runtime.fetchImpl(resolveHnPath(params.path), init);
      body = await response.text();
    } catch {
      runtime.rateLimiter.releaseHalfOpenProbe();
      runtime.onMetric?.(params.action, "network_error");
      throw new HnProxyError(
        "HN_UPSTREAM_ERROR",
        "Failed to communicate with Hacker News",
        { fallbackUrl: params.fallbackUrl },
      );
    } finally {
      clearTimeout(timer);
    }
    return classifyUpstreamOutcome(runtime, params, response, body);
  });
}
