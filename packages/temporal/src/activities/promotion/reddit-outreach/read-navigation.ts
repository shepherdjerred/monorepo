import { PromotionBrowserHttpError } from "#activities/promotion/access/browser-http-error.ts";

/** The site's name did not resolve, so no request can have reached the site. */
function rejectedBeforeNavigation(error: unknown) {
  return (
    error instanceof PromotionBrowserHttpError &&
    error.code === "navigation_failed" &&
    error.details["netError"] === "ERR_NAME_NOT_RESOLVED" &&
    error.details["requestSent"] === false &&
    /^\/v1\/tabs\/(?:open|[^/]+\/navigate)$/.test(error.suffix)
  );
}

/** Opens a page and tries again once when its name did not resolve.
 * Retry only an outreach read; open revalidates the same URL and charges the
 * existing abortable navigation budget/spacing while its account owner holds.
 */
export async function openRedditRead(
  tab: { open: (url: string) => Promise<unknown> },
  url: string,
  signal: AbortSignal,
) {
  signal.throwIfAborted();
  try {
    await tab.open(url);
  } catch (error) {
    if (!rejectedBeforeNavigation(error)) throw error;
    signal.throwIfAborted();
    await tab.open(url);
  }
}
