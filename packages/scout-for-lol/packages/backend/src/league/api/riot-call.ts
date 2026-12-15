import type { ZodError, ZodType } from "zod";
import * as Sentry from "@sentry/bun";
import type { RiotMatchId } from "@scout-for-lol/data";
import { createLogger } from "#src/logger.ts";
import {
  riotApiErrorsTotal,
  riotApiRequestsTotal,
  riotApiUnknownKeysTotal,
  updateRiotApiHealth,
} from "#src/metrics/index.ts";
import { saveFailedPayloadToS3 } from "#src/storage/s3-helpers.ts";
import { withTimeout } from "#src/utils/timeout.ts";
import { parseWithUnknownKeyFallback } from "#src/league/api/strict-with-loose-fallback.ts";
import {
  extractHttpStatus,
  isExpectedUpstreamError,
  RiotTransportError,
  RiotPayloadCaptureError,
} from "#src/league/api/client/errors.ts";

const logger = createLogger("riot-call");

/**
 * Attempts for a single Riot call when the failure never produced an HTTP
 * response (timeout or transport error). The HTTP layer below already retries
 * 429 and expected upstream statuses, so this covers only the failures it
 * cannot see. One retry: a second consecutive transport failure is either a
 * real outage or a hung route, and hammering it helps neither.
 */
const RIOT_CALL_MAX_ATTEMPTS = 2;
const RIOT_CALL_RETRY_DELAY_MS = 1000;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

function isTimeoutError(error: unknown): boolean {
  return error instanceof Error && error.message.includes("timed out");
}

type ValidationFailureSaveToS3 = {
  kind: "save-to-s3";
  assetType: "match" | "timeline";
  id: RiotMatchId;
};

export type CallRiotConfig<T> = {
  /** Metric label shared across riotApiRequestsTotal + riotApiErrorsTotal. */
  source: string;
  /** Zod schema parsed via strict-with-fallback. */
  schema: ZodType<T>;
  /**
   * Per-call context (matchId, puuid, alias, region, …) — used as the log
   * prefix and as Bugsink tags when an HTTP error is captured.
   */
  context: Record<string, string | number>;
  /**
   * Optional override for the `riotApiUnknownKeysTotal{schema=...}` label.
   * Defaults to `source`. Override to keep historical label values
   * (e.g. `"match"` instead of `"match-data"`) stable across the client
   * migration.
   */
  schemaLabel?: string;
  /**
   * What to do on a validation failure (any non-`unrecognized_keys`
   * Zod issue). Default: silent (just logs + counts the error).
   * `save-to-s3` also persists the raw payload for debugging.
   */
  onValidationFailure?: ValidationFailureSaveToS3;
  /**
   * Capture non-404 / non-upstream HTTP errors to Bugsink.
   * 404 and reviewed upstream errors are never captured —
   * they're expected operational signals, not bugs to investigate.
   */
  bugsink?: boolean;
  /**
   * Statuses this caller treats as Riot's definitive answer for the resource
   * (for example 403 for a match Riot withholds) rather than a bug. They are
   * logged and counted like other HTTP errors and still returned as one, but
   * never captured to Bugsink.
   */
  expectedAbsenceStatuses?: readonly number[];
};

type CallResult<T> =
  | { kind: "success"; data: T }
  | { kind: "validation-failure"; error: ZodError }
  | { kind: "http-404"; error: unknown }
  | { kind: "http-error"; status: number; error: unknown }
  | { kind: "transport-error"; error: unknown };

function formatContext(context: Record<string, string | number>): string {
  const entries = Object.entries(context);
  return entries.length === 0
    ? ""
    : ` [${entries.map(([k, v]) => `${k}=${v.toString()}`).join(", ")}]`;
}

function contextAsTags(
  context: Record<string, string | number>,
): Record<string, string> {
  return Object.fromEntries(
    Object.entries(context).map(([k, v]) => [k, v.toString()]),
  );
}

/** Log, count, and (for unexpected statuses) report one HTTP failure. */
function httpFailure<T>(
  config: CallRiotConfig<T>,
  status: number,
  error: unknown,
): Extract<CallResult<T>, { kind: "http-404" | "http-error" }> {
  const {
    source,
    context,
    bugsink = false,
    expectedAbsenceStatuses = [],
  } = config;
  const contextSuffix = formatContext(context);
  if (status === 404) {
    logger.info(`[${source}] ℹ️  404 not found${contextSuffix}`);
    return { kind: "http-404", error };
  }
  riotApiErrorsTotal.inc({ source, http_status: status.toString() });
  if (isExpectedUpstreamError(status)) {
    logger.warn(
      `[${source}] Riot API returned ${status.toString()}${contextSuffix} (expected upstream error)`,
    );
    return { kind: "http-error", status, error };
  }
  if (expectedAbsenceStatuses.includes(status)) {
    logger.info(
      `[${source}] ℹ️  ${status.toString()} expected absence${contextSuffix}`,
    );
    return { kind: "http-error", status, error };
  }
  logger.error(`[${source}] ❌ HTTP ${status.toString()}${contextSuffix}`);
  if (bugsink) {
    Sentry.captureException(error, {
      tags: {
        source,
        httpStatus: status.toString(),
        ...contextAsTags(context),
      },
    });
  }
  return { kind: "http-error", status, error };
}

function isRetryableRiotFailure(
  error: unknown,
  status: number | undefined,
  attempt: number,
): boolean {
  return (
    status === undefined &&
    (error instanceof RiotTransportError || isTimeoutError(error)) &&
    attempt < RIOT_CALL_MAX_ATTEMPTS
  );
}

async function fetchRiotPayload<T>(
  config: CallRiotConfig<T>,
  fn: () => Promise<unknown>,
  contextSuffix: string,
): Promise<
  { ok: true; payload: unknown } | { ok: false; result: CallResult<T> }
> {
  const { source } = config;
  let attempt = 0;
  for (;;) {
    attempt += 1;
    try {
      return { ok: true, payload: await withTimeout(fn()) };
    } catch (error) {
      if (error instanceof RiotPayloadCaptureError) throw error;
      riotApiRequestsTotal.inc({
        source,
        status: isTimeoutError(error) ? "timeout" : "error",
      });
      const status = extractHttpStatus(error);
      if (isRetryableRiotFailure(error, status, attempt)) {
        logger.warn(
          `[${source}] ⚠️ Transient failure (attempt ${attempt.toString()}/${RIOT_CALL_MAX_ATTEMPTS.toString()})${contextSuffix}; retrying`,
        );
        await sleep(RIOT_CALL_RETRY_DELAY_MS);
        continue;
      }
      updateRiotApiHealth(false);
      if (status === undefined) {
        logger.error(
          `[${source}] ❌ Error during call${contextSuffix}:`,
          error,
        );
        riotApiErrorsTotal.inc({ source, http_status: "unknown" });
        return { ok: false, result: { kind: "transport-error", error } };
      }
      return { ok: false, result: httpFailure(config, status, error) };
    }
  }
}

async function parseRiotPayload<T>(
  config: CallRiotConfig<T>,
  payload: unknown,
  contextSuffix: string,
): Promise<CallResult<T>> {
  const { source, schema, schemaLabel = source, onValidationFailure } = config;
  const parsed = parseWithUnknownKeyFallback(schema, payload);
  if (!parsed.ok) {
    logger.error(
      `[${source}] ❌ Validation failed${contextSuffix}:`,
      parsed.error,
    );
    riotApiErrorsTotal.inc({ source, http_status: "validation" });
    if (onValidationFailure?.kind === "save-to-s3") {
      await saveFailedPayloadToS3({
        matchId: onValidationFailure.id,
        assetType: onValidationFailure.assetType,
        rawPayload: payload,
        validationError: parsed.error,
      });
    }
    return { kind: "validation-failure", error: parsed.error };
  }
  if (parsed.unknownKeyPaths.length > 0) {
    logger.warn(
      `[${source}] ⚠️ Unknown keys${contextSuffix} (parsed leniently): ${parsed.unknownKeyPaths.join(", ")}`,
    );
    riotApiUnknownKeysTotal.inc(
      { schema: schemaLabel },
      parsed.unknownKeyPaths.length,
    );
  }
  return { kind: "success", data: parsed.data };
}

/**
 * Internal core: request → metric → parse → audit → policy dispatch.
 * Returns a discriminated result so the public variants can selectively
 * fold failures into `undefined` or rethrow. All shared plumbing
 * (metrics, health updates, breadcrumbs, Bugsink capture, S3 save,
 * unknown-key audit log) runs in here exactly once per call.
 */
async function runRiotCall<T>(
  config: CallRiotConfig<T>,
  fn: () => Promise<unknown>,
): Promise<CallResult<T>> {
  const { source, context } = config;
  const contextSuffix = formatContext(context);

  Sentry.addBreadcrumb({
    category: "riot-api",
    message: `Riot API call ${source}${contextSuffix}`,
    data: { source, ...context },
    level: "info",
  });

  const fetched = await fetchRiotPayload(config, fn, contextSuffix);
  if (!fetched.ok) return fetched.result;

  riotApiRequestsTotal.inc({ source, status: "success" });
  updateRiotApiHealth(true);
  return await parseRiotPayload(config, fetched.payload, contextSuffix);
}

function throwRiotFailure<T>(
  config: CallRiotConfig<T>,
  result: Exclude<CallResult<T>, { kind: "success" }>,
): never {
  switch (result.kind) {
    case "validation-failure":
      throw result.error;
    case "http-404":
    case "http-error":
    case "transport-error":
      throw result.error instanceof Error
        ? result.error
        : new Error(`Riot API call ${config.source} failed (${result.kind})`);
  }
}

/**
 * Returns `T` on success; `undefined` on any failure (validation, 404,
 * upstream outage, HTTP error, timeout, transport error). All
 * metric/log/Bugsink/S3 plumbing runs first.
 */
export async function callRiotOrUndefined<T>(
  config: CallRiotConfig<T>,
  fn: () => Promise<unknown>,
): Promise<T | undefined> {
  const result = await runRiotCall(config, fn);
  return result.kind === "success" ? result.data : undefined;
}

/**
 * Returns `T` on success and `undefined` only when Riot returns 404. All
 * validation, upstream, HTTP, timeout, and transport failures throw after
 * the shared metric/log/Bugsink/S3 plumbing runs.
 */
export async function callRiotOrUndefinedOn404<T>(
  config: CallRiotConfig<T>,
  fn: () => Promise<unknown>,
): Promise<T | undefined> {
  const result = await runRiotCall(config, fn);
  if (result.kind === "success") return result.data;
  if (result.kind === "http-404") return undefined;
  throwRiotFailure(config, result);
}

/**
 * Returns `T` on success; throws on any failure (after full plumbing
 * runs). Validation failures throw the `ZodError`; HTTP/transport
 * failures throw the underlying error.
 */
export async function callRiotOrThrow<T>(
  config: CallRiotConfig<T>,
  fn: () => Promise<unknown>,
): Promise<T> {
  const result = await runRiotCall(config, fn);
  if (result.kind === "success") return result.data;
  throwRiotFailure(config, result);
}
