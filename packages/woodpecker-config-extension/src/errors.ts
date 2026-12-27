import type { ErrorContext } from "@shepherdjerred/bugsink-config/server";
import type { Hono } from "hono";
import { routePath } from "hono/route";

export type ReportError = (error: unknown, context?: ErrorContext) => void;

type UpstreamService = "github" | "woodpecker";

/** Expected webhook/stack race where the signed pipeline head or stack chain is already superseded. */
export class StackSelectionSupersededError extends Error {
  constructor(message: string, options?: { readonly cause?: unknown }) {
    super(message, options);
    this.name = "StackSelectionSupersededError";
  }
}

/** Policy rejection during GitHub stack verification (e.g., untrusted ancestor or oversized stack). */
export class StackSelectionRejectedError extends Error {
  constructor(message: string, options?: { readonly cause?: unknown }) {
    super(message, options);
    this.name = "StackSelectionRejectedError";
  }
}

/** Policy or structural rejection during merge-train verification. */
export class MergeTrainRejectedError extends Error {
  constructor(message: string, options?: { readonly cause?: unknown }) {
    super(message, options);
    this.name = "MergeTrainRejectedError";
  }
}

/** Transient upstream API failure (5xx, timeout, rate limit, or network error). */
export class UpstreamLookupError extends Error {
  readonly service: UpstreamService;
  readonly status: number | undefined;

  constructor(
    service: UpstreamService,
    message: string,
    options?: {
      readonly status?: number | undefined;
      readonly cause?: unknown;
    },
  ) {
    super(
      message,
      options?.cause === undefined ? undefined : { cause: options.cause },
    );
    this.name = "UpstreamLookupError";
    this.service = service;
    this.status = options?.status;
  }
}

function isTransientUpstreamResponse(response: Response): boolean {
  if (
    response.status >= 500 ||
    response.status === 429 ||
    response.status === 408
  ) {
    return true;
  }
  return (
    response.status === 403 &&
    (response.headers.get("x-ratelimit-remaining") === "0" ||
      response.headers.has("retry-after"))
  );
}

function errorSummary(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Execute an upstream HTTP fetch, translating network and timeout failures into
 * `UpstreamLookupError` so the error boundary returns HTTP 503 and reports which
 * upstream failed.
 */
export async function fetchUpstream(
  service: UpstreamService,
  label: string,
  run: () => Promise<Response>,
): Promise<Response> {
  try {
    return await run();
  } catch (error: unknown) {
    throw new UpstreamLookupError(service, `${label}: ${errorSummary(error)}`, {
      cause: error,
    });
  }
}

/**
 * Build `UpstreamLookupError` for transient HTTP responses (5xx, 408, 429, or
 * rate-limit 403) and a plain `Error` for unexpected non-transient statuses.
 */
export function upstreamStatusError(
  service: UpstreamService,
  response: Response,
  message: string,
): Error {
  if (isTransientUpstreamResponse(response)) {
    return new UpstreamLookupError(service, message, {
      status: response.status,
    });
  }
  return new Error(message);
}

/**
 * Read JSON from an upstream HTTP response, translating truncated or broken
 * response streams into `UpstreamLookupError`.
 */
export async function readUpstreamJson(
  service: UpstreamService,
  response: Response,
  label: string,
): Promise<unknown> {
  try {
    return await response.json();
  } catch (error: unknown) {
    throw new UpstreamLookupError(service, `${label}: ${errorSummary(error)}`, {
      cause: error,
    });
  }
}

/** Parse a signed request body; malformed JSON is an expected input error. */
export function parseSignedPayload(body: string): unknown {
  try {
    return JSON.parse(body) as unknown;
  } catch {
    return undefined;
  }
}

/** Report unexpected failures without exposing request data to callers. */
export function registerErrorBoundary(
  app: Hono,
  reportError?: ReportError,
): void {
  app.onError((error, context) => {
    if (error instanceof StackSelectionSupersededError) {
      console.warn(
        JSON.stringify({
          component: "ci-config-extension",
          event: "stack_selection_superseded",
          message: error.message,
        }),
      );
      return context.json({ configs: [] }, 200);
    }
    if (
      error instanceof StackSelectionRejectedError ||
      error instanceof MergeTrainRejectedError
    ) {
      console.warn(
        JSON.stringify({
          component: "ci-config-extension",
          event: "pipeline_rejected",
          error: error.name,
          message: error.message,
        }),
      );
      return context.json({ error: error.message }, 403);
    }
    const request = { method: context.req.method, route: routePath(context) };
    if (error instanceof UpstreamLookupError) {
      reportError?.(error, {
        ...request,
        operation: "upstream-lookup",
        upstream: error.service,
        upstreamStatus: error.status,
      });
      console.warn(
        JSON.stringify({
          component: "ci-config-extension",
          event: "upstream_lookup_failed",
          service: error.service,
          ...(error.status === undefined ? {} : { status: error.status }),
          message: error.message,
        }),
      );
      return context.json({ error: "upstream service unavailable" }, 503);
    }
    reportError?.(error, request);
    console.error("CI config extension request failed");
    return context.json({ error: "internal server error" }, 500);
  });
}
