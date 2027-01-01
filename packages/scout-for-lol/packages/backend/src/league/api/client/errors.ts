import type { AdmitReason } from "./rate-budget.ts";

/**
 * HTTP status codes from the Riot API that indicate a temporary upstream
 * outage. These are expected during maintenance windows and should not be
 * reported to Bugsink as unexpected errors.
 *
 * The standard origin failures are 502/503/504. Cloudflare 520/522/524 are
 * included because Scout has observed them as transient Riot edge failures.
 * Other Cloudflare statuses remain visible because they can indicate durable
 * DNS, firewall, or TLS configuration failures.
 */
export const EXPECTED_UPSTREAM_STATUS_CODES = new Set([
  502, // Bad Gateway
  503, // Service Unavailable (Riot API maintenance / server load)
  504, // Gateway Timeout
  520, // Cloudflare: Web Server Returned an Unknown Error
  522, // Cloudflare: Connection Timed Out
  524, // Cloudflare: A Timeout Occurred
]);

export type RiotHttpErrorOptions = {
  status: number;
  statusText: string;
  body: unknown;
  url: string;
  headers: Headers;
};

/**
 * Custom error thrown when a Riot API HTTP request returns a non-2xx response.
 *
 * A Riot URL holds a player's ID or Riot ID, and a response body can name one.
 * Errors reach logs and error reports, so the message names the endpoint only,
 * and `url` and `body` are private fields behind getters, which loggers don't
 * print. The other Riot errors here do the same.
 */
export class RiotHttpError extends Error {
  public readonly status: number;
  public readonly statusText: string;
  readonly #body: unknown;
  readonly #url: string;
  public readonly headers: Headers;
  public readonly riotTraceId?: string;

  constructor(options: RiotHttpErrorOptions) {
    super(
      `Riot API HTTP ${options.status.toString()} (${options.statusText}) for ${endpointTemplate(options.url)}`,
    );
    this.name = "RiotHttpError";
    this.status = options.status;
    this.statusText = options.statusText;
    this.#body = options.body;
    this.#url = options.url;
    this.headers = options.headers;
    const traceId = options.headers.get("x-riot-edge-trace-id");
    if (traceId !== null && traceId.length > 0) {
      this.riotTraceId = traceId;
    }
  }

  public get body(): unknown {
    return this.#body;
  }

  public get url(): string {
    return this.#url;
  }
}

/**
 * A request that did not receive an HTTP response from Riot. These failures
 * are an expected external-boundary condition, distinct from local database
 * and persisted-contract failures that callers must surface.
 */
export class RiotTransportError extends Error {
  readonly #url: string;

  constructor(url: string, cause: unknown) {
    // Bun's network errors hold the full URL in `path`, which can be
    // overwritten but not deleted.
    if (cause instanceof Error && "path" in cause) {
      Reflect.set(cause, "path", endpointTemplate(url));
    }
    super(`Riot API transport failure for ${endpointTemplate(url)}`, { cause });
    this.name = "RiotTransportError";
    this.#url = url;
  }

  public get url(): string {
    return this.#url;
  }
}

/**
 * A request the budget refused and was never sent: a request that asked to be
 * refused rather than held (the crawl) met a full window, a cooldown, or a
 * probe in flight. `waitMs` is the ledger's estimate of when it may succeed.
 */
export class RiotBudgetRefusedError extends Error {
  readonly #url: string;
  public readonly reason: AdmitReason;
  public readonly waitMs: number;

  constructor(url: string, refusal: { reason: AdmitReason; waitMs: number }) {
    super(
      `Riot budget refused ${endpointTemplate(url)} (${refusal.reason}; retry in ${refusal.waitMs.toString()}ms)`,
    );
    this.name = "RiotBudgetRefusedError";
    this.#url = url;
    this.reason = refusal.reason;
    this.waitMs = refusal.waitMs;
  }

  public get url(): string {
    return this.#url;
  }
}

/** An application capture hook failed after a successful upstream response. */
export class RiotPayloadCaptureError extends Error {
  constructor(cause: unknown) {
    super("Riot response capture failed", { cause });
    this.name = "RiotPayloadCaptureError";
  }
}

/**
 * Extract an HTTP status only from the error type owned by the Riot client.
 * This keeps similarly shaped errors from Discord and other APIs out of Riot's
 * upstream-error policy.
 */
export function extractHttpStatus(error: unknown): number | undefined {
  return error instanceof RiotHttpError ? error.status : undefined;
}

/**
 * Checks whether an HTTP status code is an expected upstream outage (502, 503, 504, 520, 522, 524).
 */
export function isExpectedUpstreamError(status: number | undefined): boolean {
  return status !== undefined && EXPECTED_UPSTREAM_STATUS_CODES.has(status);
}

/**
 * Riot's definitive answer that it will not serve a resource: 403 for a
 * match it withholds (for example a client-only custom) and 404 for one it
 * does not have. Unlike an outage or timeout, retrying cannot change it.
 */
export type RiotSourceAbsence = "forbidden" | "not_found";

export function riotSourceAbsence(
  error: unknown,
): RiotSourceAbsence | undefined {
  const status = extractHttpStatus(error);
  if (status === 403) return "forbidden";
  return status === 404 ? "not_found" : undefined;
}

/**
 * Route segments that are identifiers rather than part of the endpoint's
 * shape, keyed by the segment that precedes them. Riot's match ids carry a
 * platform prefix (`NA1_123`), so the template must not leave them in place.
 */
const IDENTIFIER_AFTER_SEGMENT: ReadonlyMap<string, string> = new Map([
  ["matches", "{matchId}"],
  ["by-puuid", "{puuid}"],
  ["by-summoner", "{puuid}"],
  ["teams", "{teamId}"],
]);

/**
 * Stable Bugsink grouping key for a Riot request URL: host and route with
 * identifiers replaced and the query string dropped, so one endpoint failing
 * for many matches or players is one issue rather than one per id.
 */
export function endpointTemplate(url: string): string {
  if (!URL.canParse(url)) {
    // Only test doubles construct errors with bare labels; there is no route
    // to normalize. This runs inside Bugsink's beforeSend, which must not
    // throw and lose the event it is grouping.
    return url.split("?", 1)[0] ?? url;
  }
  const parsed = new URL(url);
  const segments = parsed.pathname.split("/");
  const templated = segments.map((segment, index) => {
    if (segment === "by-riot-id" || IDENTIFIER_AFTER_SEGMENT.has(segment))
      return segment;
    if (segments[index - 1] === "by-riot-id") return "{gameName}";
    if (segments[index - 2] === "by-riot-id") return "{tagLine}";
    const previous = segments[index - 1];
    return previous === undefined
      ? segment
      : (IDENTIFIER_AFTER_SEGMENT.get(previous) ?? segment);
  });
  return `${parsed.host}${templated.join("/")}`;
}

const MAX_RIOT_CAUSE_DEPTH = 10;

function causedByRiot429(error: unknown): boolean {
  const visited = new Set<unknown>();
  let current: unknown = error;
  for (let depth = 0; depth < MAX_RIOT_CAUSE_DEPTH; depth += 1) {
    if (!(current instanceof Error) || visited.has(current)) {
      return false;
    }
    visited.add(current);
    if (current instanceof RiotHttpError && current.status === 429) {
      return true;
    }
    current = current.cause;
  }
  return false;
}

/**
 * Whether `error` is a transient retryable Riot HTTP 429 on Temporal Activity
 * attempt 1. Kept in this leaf module so neither `bugsink-filters.ts` nor
 * `temporal/error-reporting.ts` pulls in extra runtime dependencies.
 */
export function isRetryableAttemptOneRiot429(
  error: unknown,
  attempt: unknown,
): boolean {
  if (attempt !== 1 && attempt !== "1") {
    return false;
  }
  if (
    typeof error === "object" &&
    error !== null &&
    Reflect.get(error, "nonRetryable") === true
  ) {
    return false;
  }
  return causedByRiot429(error);
}
