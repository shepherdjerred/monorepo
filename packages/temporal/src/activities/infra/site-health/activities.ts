import { createActivityObservability } from "#activities/activity-observability.ts";
import { SITE_HEALTH_TARGETS } from "#config/site-health-targets.ts";
import {
  siteHealthCheckOk,
  siteHealthLastRunTimestamp,
} from "#observability/metrics-site-health.ts";
import type {
  SiteHealthCheckResult,
  SiteHealthReport,
  SiteHealthTarget,
  SiteHealthTargetResult,
} from "#shared/site-health/types.ts";
import {
  checkFavicon,
  checkLlms,
  checkNotFound,
  checkRobots,
  checkRoot,
  checkSitemap,
  checkWwwRedirect,
  type SiteHealthFetch,
} from "./checks.ts";

const { jsonLog } = createActivityObservability("site-health", "siteHealth");

/** Targets probed concurrently so the full audit completes well under 30 s. */
const CONCURRENCY = 5;

const defaultFetch: SiteHealthFetch = (url, init) => fetch(url, init);

/** Run every configured live HTTP check for a single site target. */
export async function probeSiteHealthTarget(
  target: SiteHealthTarget,
  fetchFn: SiteHealthFetch = defaultFetch,
): Promise<SiteHealthTargetResult> {
  const tasks: Promise<SiteHealthCheckResult>[] = [checkRoot(target, fetchFn)];
  if (target.expectRobotsTxt) {
    tasks.push(checkRobots(target, fetchFn));
  }
  if (target.sitemapPath !== undefined) {
    tasks.push(checkSitemap(target, target.sitemapPath, fetchFn));
  }
  if (target.expectLlmsTxt) {
    tasks.push(checkLlms(target, fetchFn));
  }
  if (target.expectFaviconIco) {
    tasks.push(checkFavicon(target, fetchFn));
  }
  if (target.expectReal404) {
    tasks.push(checkNotFound(target, fetchFn));
  }
  if (target.checkWwwRedirect) {
    tasks.push(checkWwwRedirect(target, fetchFn));
  }

  const checks = await Promise.all(tasks);
  return {
    site: target.host,
    checks,
    failedChecks: checks
      .filter((entry) => !entry.ok)
      .map((entry) => entry.check),
  };
}

/**
 * Probe every configured target with bounded concurrency, preserving input
 * order. Individual HTTP or network errors become failed check results so every
 * site still reports its Prometheus series.
 */
export async function probeAllSiteHealthTargets(
  targets: readonly SiteHealthTarget[],
  fetchFn: SiteHealthFetch = defaultFetch,
): Promise<SiteHealthReport> {
  const results: SiteHealthTargetResult[] = [];
  let next = 0;

  async function worker(): Promise<void> {
    for (;;) {
      const index = next;
      next += 1;
      const target = targets[index];
      if (target === undefined) return;
      results[index] = await probeSiteHealthTarget(target, fetchFn);
    }
  }

  await Promise.all(
    Array.from({ length: Math.min(CONCURRENCY, targets.length) }, worker),
  );

  return {
    results,
    regressions: results.flatMap((targetResult) =>
      targetResult.failedChecks.map((check) => `${targetResult.site}:${check}`),
    ),
  };
}

/** Replace every series in one synchronous block so a scrape sees one run. */
export function recordSiteHealthMetrics(
  report: SiteHealthReport,
  nowSeconds: number,
): void {
  siteHealthCheckOk.reset();
  siteHealthLastRunTimestamp.reset();
  for (const targetResult of report.results) {
    for (const checkResult of targetResult.checks) {
      siteHealthCheckOk.set(
        { site: targetResult.site, check: checkResult.check },
        checkResult.ok ? 1 : 0,
      );
    }
    siteHealthLastRunTimestamp.set({ site: targetResult.site }, nowSeconds);
  }
}

export type SiteHealthActivities = typeof siteHealthActivities;

export const siteHealthActivities = {
  async probeSiteHealth(): Promise<SiteHealthReport> {
    const report = await probeAllSiteHealthTargets(SITE_HEALTH_TARGETS);
    recordSiteHealthMetrics(report, Date.now() / 1000);
    for (const targetResult of report.results) {
      const failed = targetResult.checks.filter((entry) => !entry.ok);
      jsonLog(
        failed.length > 0 ? "warning" : "info",
        `Site-health probe: ${targetResult.site}`,
        {
          site: targetResult.site,
          checksRun: targetResult.checks.length,
          failedChecks: targetResult.failedChecks,
          failures: failed.map((entry) => ({
            check: entry.check,
            detail: entry.detail,
          })),
        },
      );
    }
    return report;
  },
};
