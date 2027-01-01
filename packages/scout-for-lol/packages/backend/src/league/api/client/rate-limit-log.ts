import { createLogger } from "#src/logger.ts";
import type { RiotPriority } from "./rate-budget-scope.ts";
import {
  parseAppRateLimitWindows,
  parseMethodRateLimitWindows,
  retryAfterOf,
  type AppRateLimitWindow,
  type RateLimitType,
} from "./rate-limit-headers.ts";

const logger = createLogger("rate-limiter");

/** Each window as `count/limit:seconds`, or `none` when Riot sent no counts. */
function usage(windows: AppRateLimitWindow[]): string {
  if (windows.length === 0) return "none";
  return windows
    .map(({ count, limit, windowSeconds }) =>
      [`${count.toString()}/${limit.toString()}`, windowSeconds].join(":"),
    )
    .join(",");
}

/**
 * One line for every 429, in every class, retried or not. It names the
 * endpoint's template and never the URL, which holds a player's ID.
 */
export function logRateLimited(
  headers: Headers,
  request: {
    route: string;
    method: string;
    limitType: RateLimitType;
    priority: RiotPriority;
    attempt: number;
  },
): void {
  const { route, method, limitType, priority, attempt } = request;
  const retryAfterMs = retryAfterOf(headers);
  const retryAfter =
    retryAfterMs === undefined
      ? "none"
      : `${(retryAfterMs / 1000).toString()}s`;
  logger.info(
    `429 from Riot API: host=${route} endpoint=${method} limit_type=${limitType} retry_after=${retryAfter} class=${priority} attempt=${attempt.toString()} app_count=${usage(parseAppRateLimitWindows(headers))} method_count=${usage(parseMethodRateLimitWindows(headers))}`,
  );
}
