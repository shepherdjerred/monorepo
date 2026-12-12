import { z } from "zod/v4";
import { PromotionBrowserHttpError } from "#activities/promotion/access/browser-http-error.ts";

const NavigationResolutionError = z.object({
  error: z.literal("could not resolve navigation host"),
  code: z.literal("error"),
});

function rejectedBeforeNavigation(error: unknown) {
  if (
    !(error instanceof PromotionBrowserHttpError) ||
    error.status !== 403 ||
    !/^\/(?:instances\/[^/]+\/tabs\/open|tabs\/[^/]+\/navigate)$/.test(
      error.suffix,
    )
  )
    return false;
  try {
    return NavigationResolutionError.safeParse(JSON.parse(error.detail))
      .success;
  } catch {
    return false;
  }
}

/** PinchTab rejects this resolver failure before creating/navigating a tab.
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
