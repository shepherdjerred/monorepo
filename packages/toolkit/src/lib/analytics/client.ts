import {
  createTRPCClient,
  routerType,
  httpBatchLink,
  TRPCClientError,
} from "@trpc/client";
import type { AppRouter } from "@shepherdjerred/analytics/trpc-contract";
import { z } from "zod";

export const DEFAULT_ANALYTICS_URL = "https://analytics.tailnet-1a49.ts.net";
const REQUEST_TIMEOUT_MS = 30_000;

const TrpcErrorDataSchema = z.object({
  httpStatus: z.number().optional(),
  code: z.string().optional(),
});

/**
 * Resolves the Analytics base URL from explicit `--url`, `ANALYTICS_URL`, or
 * the tailnet console default. Rejects embedded credentials and strips any
 * trailing `/trpc` suffix so callers can pass either origin or endpoint.
 */
export function resolveAnalyticsBaseUrl(explicitUrl?: string): string {
  const envUrl = Bun.env["ANALYTICS_URL"]?.trim();
  const raw =
    explicitUrl !== undefined && explicitUrl.trim().length > 0
      ? explicitUrl.trim()
      : envUrl !== undefined && envUrl.length > 0
        ? envUrl
        : DEFAULT_ANALYTICS_URL;

  const parsed = new URL(raw);
  if (parsed.username.length > 0 || parsed.password.length > 0) {
    throw new Error("ANALYTICS_URL must not include credentials.");
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    throw new Error("ANALYTICS_URL must use http or https.");
  }

  const pathname = parsed.pathname.replace(/\/+$/u, "").replace(/\/trpc$/u, "");
  return `${parsed.origin}${pathname}`;
}

type TrpcFetchFn = NonNullable<Parameters<typeof httpBatchLink>[0]["fetch"]>;

const timedTrpcFetch: TrpcFetchFn = async (target, init) => {
  const requestInit: RequestInit = {
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  };
  if (init?.method !== undefined) {
    requestInit.method = init.method;
  }
  if (init?.headers !== undefined) {
    requestInit.headers = new Headers(init.headers);
  }
  if (typeof init?.body === "string") {
    requestInit.body = init.body;
  }
  const url = target instanceof Request ? target.url : String(target);
  const res = await fetch(url, requestInit);
  return {
    ok: res.ok,
    status: res.status,
    headers: res.headers,
    body: null,
    text: () => res.text(),
    json: (): Promise<unknown> => res.json(),
  };
};

/** Creates a typed credentialless tRPC client for the Analytics admin server. */
export function createAnalyticsClient(explicitUrl?: string) {
  const baseUrl = resolveAnalyticsBaseUrl(explicitUrl);
  return createTRPCClient({
    router: routerType<AppRouter>(),
    links: [
      httpBatchLink({
        url: `${baseUrl}/trpc`,
        fetch: timedTrpcFetch,
      }),
    ],
  });
}

/** Formats tRPC and transport errors concisely for CLI stderr. */
export function formatAnalyticsError(error: unknown): string {
  if (error instanceof TRPCClientError) {
    const parsed = TrpcErrorDataSchema.safeParse(error.data);
    const status = parsed.data?.httpStatus;
    const prefix =
      status === undefined
        ? "Analytics API error"
        : `Analytics API error (${String(status)})`;
    return `${prefix}: ${error.message}`;
  }
  return error instanceof Error ? error.message : "Unknown error occurred";
}
