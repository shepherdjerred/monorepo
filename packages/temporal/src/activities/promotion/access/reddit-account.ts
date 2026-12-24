import {
  recordedFailures,
  type PromotionBrowserOptions,
  type RedditAccountFailureDetail,
} from "./browser-profile.ts";
import { promotionPublicUrl } from "#activities/promotion/redaction.ts";
import {
  assertRedditBrowserAccess,
  RedditBrowserReadError,
} from "#activities/promotion/reddit-discovery/browser-reader.ts";
import {
  isRedditStandaloneComposerUrl,
  mcserversModernBrowserAccessScript,
  redditStandaloneComposer,
  redditBrowserAccessScript,
} from "#activities/promotion/reddit-discovery/browser-scripts.ts";

/** Once access fails this browser can only dispose its owned tab. */
export class RedditBrowserAccount {
  readonly options: PromotionBrowserOptions;
  private stopped: Error | undefined;
  constructor(options: PromotionBrowserOptions) {
    const account = options.redditAccount;
    this.options =
      account === undefined
        ? options
        : {
            ...options,
            redditAccount: {
              success: account.success,
              stopComposer: (error) => {
                this.stopped = error;
              },
              failure: async (failure) => {
                await account.failure(failure);
                this.stopped = new RedditBrowserReadError(
                  failure.kind === "logged-out" ? "identity" : failure.kind,
                  "Reddit account access failed; this browser task is stopped",
                  failure.retryAt,
                );
                recordedFailures.add(this.stopped);
              },
            },
          };
  }
  assertRequest(suffix: string) {
    if (
      this.stopped !== undefined &&
      !/^\/v1\/tabs\/[^/]+\/close$/.test(suffix)
    )
      throw this.stopped;
  }
}

export async function reportRedditBrowserFailure(
  options: PromotionBrowserOptions,
  error: RedditBrowserReadError,
  detail?: RedditAccountFailureDetail,
) {
  const account = options.redditAccount;
  if (account === undefined || error.kind === "page" || error.kind === "cursor")
    return;
  if (error.kind === "composer-challenge") {
    account.stopComposer?.(error);
    return;
  }
  await account.failure({
    kind: error.kind === "identity" ? "logged-out" : error.kind,
    retryAt: error.retryAt,
    detail: {
      ...detail,
      signal: detail?.signal ?? error.signal,
      message: detail?.message ?? error.message,
    },
  });
  recordedFailures.add(error);
}

/**
 * A server error page has no account header, so it proves no sign-out. Its rate
 * limits and challenges are recognised before the identity is.
 */
function assertRedditPageServed(
  error: RedditBrowserReadError,
  httpStatus = 200,
): void {
  if (error.kind === "identity" && httpStatus >= 500)
    throw new RedditBrowserReadError("page", "Reddit answered a server error");
}

export async function checkRedditAccountRead(input: {
  options: PromotionBrowserOptions;
  targetId: string;
  url: string;
  /** The site's HTTP status, when the browser service loaded this page. */
  httpStatus?: number | undefined;
  evaluate: (script: string) => Promise<unknown>;
}) {
  if (input.options.redditAccount === undefined) return;
  const url = new URL(input.url);
  const composer = redditStandaloneComposer(input.targetId);
  const communityPath =
    composer === undefined
      ? undefined
      : new URL(composer).pathname.replace(/submit\/$/, "");
  const isComposer = isRedditStandaloneComposerUrl(input.targetId, url);
  const modernMcservers =
    composer !== undefined &&
    communityPath !== undefined &&
    url.origin === "https://www.reddit.com" &&
    (isComposer ||
      (url.pathname.toLowerCase().startsWith(communityPath.toLowerCase()) &&
        /^\/r\/\w+\/comments\/[a-z0-9]+(?:\/[^/]+)?\/?$/i.test(url.pathname)));
  try {
    assertRedditBrowserAccess(
      await input.evaluate(
        modernMcservers
          ? mcserversModernBrowserAccessScript
          : redditBrowserAccessScript,
      ),
      "the_storm_mc",
      Date.now(),
      modernMcservers,
    );
  } catch (error) {
    if (error instanceof RedditBrowserReadError) {
      assertRedditPageServed(error, input.httpStatus);
      if (modernMcservers && !isComposer && error.kind === "identity")
        throw new RedditBrowserReadError(
          "page",
          "The modern Reddit post did not prove the current account owns it",
        );
      await reportRedditBrowserFailure(input.options, error, {
        source: input.targetId,
        url: promotionPublicUrl(input.url),
      });
    }
    throw error;
  }
  await input.options.redditAccount.success();
}

export function redditBrowserRateLimit(
  retryAfter: string | null,
  now = Date.now(),
) {
  const seconds =
    retryAfter === null || retryAfter.trim() === ""
      ? Number.NaN
      : Number(retryAfter);
  const deadline =
    Number.isFinite(seconds) && seconds >= 0
      ? now + seconds * 1000
      : Date.parse(retryAfter ?? "");
  const retryAt =
    Number.isFinite(deadline) && Math.abs(deadline) <= 8_640_000_000_000_000
      ? new Date(deadline).toISOString()
      : null;
  return new RedditBrowserReadError(
    "rate-limit",
    "Reddit browser returned HTTP 429",
    retryAt,
  );
}
