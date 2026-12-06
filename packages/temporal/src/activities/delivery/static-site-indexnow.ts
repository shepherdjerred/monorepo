import {
  submitIndexNowUrls,
  type IndexNowFetcher,
} from "@shepherdjerred/root-scripts/lib/sites/indexnow.ts";
import { log } from "#observability/log.ts";

/**
 * Best-effort IndexNow notification after the live site is verified.
 * Strictly non-fatal: failures are logged and never fail an accepted release.
 */
export async function notifyIndexNow(
  siteUrl: string,
  source: string,
  fetchImpl: IndexNowFetcher | undefined,
): Promise<void> {
  if (fetchImpl === undefined) return;
  try {
    const result = await submitIndexNowUrls({
      siteUrl,
      distDir: source,
      fetchImpl,
    });
    if (result.status === "submitted") {
      log("info", "Submitted static-site URLs to IndexNow", {
        module: "delivery-static-site",
        host: result.host,
        httpStatus: result.httpStatus,
        urlCount: result.urls.length,
      });
    } else if (result.status === "skipped") {
      log("info", "Skipped IndexNow submission for static site", {
        module: "delivery-static-site",
        host: result.host,
        reason: result.reason,
      });
    } else {
      log("warning", "IndexNow submission failed for static site", {
        module: "delivery-static-site",
        host: result.host,
        reason: result.reason,
        urlCount: result.urls.length,
      });
    }
  } catch (error) {
    log("warning", "IndexNow submission threw unexpectedly for static site", {
      module: "delivery-static-site",
      siteUrl,
      error: error instanceof Error ? error.message : String(error),
    });
  }
}
