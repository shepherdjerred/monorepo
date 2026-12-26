import { z } from "zod";

/**
 * Services permanently exempt from Errors startup check-ins (Errors cannot
 * report to itself).
 */
const PERMANENTLY_EXEMPT_COMPONENTS: ReadonlySet<string> = new Set(["errors"]);

/**
 * Shrinking exception list of hosted components that do not yet send startup
 * check-ins to Errors. Remove entries as services wire `sendErrorCheckIn`;
 * never add new hosted services here. Once empty, missing check-ins can
 * graduate from warning to blocking (while still failing open if Errors is
 * unreachable).
 */
export const ERRORS_CHECKIN_EXCEPTIONS: ReadonlySet<string> = new Set([
  "cloudflare-tunnel",
  "seaweedfs",
  "tempo",
  "loki",
  "prometheus",
]);

const CheckInListResponseSchema = z.object({
  items: z.array(
    z.object({
      component: z.string(),
      release: z.string(),
      checkedInAt: z.string(),
    }),
  ),
});

export type ErrorsCheckInFetch = (
  input: string,
  init?: RequestInit,
) => Promise<Response>;

export type ErrorsCheckInCheckInput = {
  readonly errorsApiUrl: string | undefined;
  readonly component: string;
  readonly release: string;
  readonly environment?: string | undefined;
  readonly fetchImpl?: ErrorsCheckInFetch | undefined;
  readonly timeoutMs?: number | undefined;
  readonly exceptions?: ReadonlySet<string> | undefined;
};

export type ErrorsCheckInResult =
  | { readonly status: "verified"; readonly checkedInAt: string }
  | { readonly status: "exempt"; readonly reason: string }
  | {
      readonly status: "warning";
      readonly code: "missing_checkin" | "errors_unreachable" | "unconfigured";
      readonly message: string;
    };

/**
 * Checks whether a release has recorded a startup check-in in Errors.
 * Always fails open with a warning if Errors is down, unreachable, or
 * unconfigured — never throws or blocks a deployment.
 */
export async function checkReleaseErrorsCheckIn(
  input: ErrorsCheckInCheckInput,
): Promise<ErrorsCheckInResult> {
  if (PERMANENTLY_EXEMPT_COMPONENTS.has(input.component)) {
    return {
      status: "exempt",
      reason: `${input.component} is permanently exempt from Errors check-ins`,
    };
  }
  const exceptions = input.exceptions ?? ERRORS_CHECKIN_EXCEPTIONS;
  if (exceptions.has(input.component)) {
    return {
      status: "exempt",
      reason: `${input.component} is on the shrinking Errors check-in exception list`,
    };
  }
  if (
    input.errorsApiUrl === undefined ||
    input.errorsApiUrl.trim().length === 0
  ) {
    return {
      status: "warning",
      code: "unconfigured",
      message: `ERRORS_API_URL is not configured; cannot verify check-in for ${input.component}@${input.release}`,
    };
  }

  const base = input.errorsApiUrl.replace(/\/+$/u, "");
  const params = new URLSearchParams({
    component: input.component,
    release: input.release,
  });
  if (input.environment !== undefined && input.environment.trim().length > 0) {
    params.set("environment", input.environment.trim());
  }

  const fetchFn: ErrorsCheckInFetch = input.fetchImpl ?? fetch;
  try {
    const response = await fetchFn(
      `${base}/api/v1/check-ins?${params.toString()}`,
      {
        method: "GET",
        signal: AbortSignal.timeout(input.timeoutMs ?? 3000),
      },
    );
    if (!response.ok) {
      return {
        status: "warning",
        code: "errors_unreachable",
        message: `Errors check-in lookup returned HTTP ${String(response.status)}; failing open without blocking ${input.component}@${input.release}`,
      };
    }
    const parsed = CheckInListResponseSchema.safeParse(await response.json());
    if (!parsed.success) {
      return {
        status: "warning",
        code: "errors_unreachable",
        message: `Errors check-in lookup returned an unexpected payload; failing open without blocking ${input.component}@${input.release}`,
      };
    }
    const first = parsed.data.items[0];
    if (first !== undefined) {
      return { status: "verified", checkedInAt: first.checkedInAt };
    }
    return {
      status: "warning",
      code: "missing_checkin",
      message: `No Errors startup check-in recorded for ${input.component} release ${input.release}`,
    };
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    return {
      status: "warning",
      code: "errors_unreachable",
      message: `Errors service unreachable (${detail}); failing open without blocking ${input.component}@${input.release}`,
    };
  }
}

export async function warnMissingErrorsCheckIn(
  input: ErrorsCheckInCheckInput,
  log: (line: string) => void = console.warn,
): Promise<ErrorsCheckInResult> {
  const result = await checkReleaseErrorsCheckIn(input);
  if (result.status === "warning") {
    log(
      JSON.stringify({
        level: "warn",
        message: "delivery_errors_checkin_warning",
        code: result.code,
        component: input.component,
        release: input.release,
        environment: input.environment,
        detail: result.message,
      }),
    );
  }
  return result;
}
