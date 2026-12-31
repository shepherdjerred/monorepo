import {
  riotApiAppRateLimitCount,
  riotApiAppRateLimitLimit,
  riotApiAppWindowCrawlShareRatio,
  riotApiAppWindowPersonalShareRatio,
  riotApiAppWindowUtilisationRatio,
  riotApiMethodRateLimitCount,
  riotApiMethodRateLimitLimit,
} from "#src/metrics/riot-rate-limit.ts";
import type { RiotBudgetLedger } from "./rate-budget.ts";
import type { YieldingRiotPriority } from "./rate-budget-window.ts";
import {
  parseAppRateLimitWindows,
  parseMethodRateLimitWindows,
} from "./rate-limit-headers.ts";

const SHARE_GAUGES: [
  YieldingRiotPriority,
  typeof riotApiAppWindowCrawlShareRatio,
][] = [
  ["crawl", riotApiAppWindowCrawlShareRatio],
  ["personal", riotApiAppWindowPersonalShareRatio],
];

/** Publishes the key-wide usage of every window this response taught. */
export function publishRateLimitUsage(
  ledger: RiotBudgetLedger,
  endpoint: { route: string; method: string },
  headers: Headers,
): void {
  const { route, method } = endpoint;
  for (const window of parseAppRateLimitWindows(headers)) {
    const labels = { route, window_seconds: window.windowSeconds.toString() };
    riotApiAppRateLimitCount.set(labels, window.count);
    riotApiAppRateLimitLimit.set(labels, window.limit);
  }
  for (const window of parseMethodRateLimitWindows(headers)) {
    const labels = {
      route,
      method,
      window_seconds: window.windowSeconds.toString(),
    };
    riotApiMethodRateLimitCount.set(labels, window.count);
    riotApiMethodRateLimitLimit.set(labels, window.limit);
  }
  for (const window of ledger.windowUsage(route)) {
    if (window.limit <= 0) continue;
    const labels = { route, window_seconds: window.windowSeconds.toString() };
    riotApiAppWindowUtilisationRatio.set(labels, window.count / window.limit);
    // Only a ledger the class runs through knows its share; elsewhere the
    // series is absent rather than a misleading zero.
    for (const [priority, gauge] of SHARE_GAUGES) {
      if (ledger.isAttributed(priority)) {
        gauge.set(labels, window.yieldingCounts[priority] / window.limit);
      }
    }
  }
}
