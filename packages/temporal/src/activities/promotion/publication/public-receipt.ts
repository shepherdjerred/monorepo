import { z } from "zod/v4";
import type { PromotionTarget } from "#shared/promotion/model.ts";
import { PromotionBrowser } from "#activities/promotion/browser.ts";
import { isPageNotReady } from "#activities/promotion/access/browser-http-error.ts";
import { reportPageFailure } from "#activities/promotion/access/failure-report.ts";
import { promotionObservationText } from "./observation.ts";

const RedditPublicFeedSchema = z
  .array(
    z.strictObject({
      id: z.string().regex(/^[a-z0-9]+$/u),
      // Reddit writes its offset as +0000, which z.iso.datetime refuses.
      createdAt: z
        .string()
        .refine((value) => Number.isFinite(Date.parse(value))),
    }),
  )
  .max(200);

export function publicRedditRemoval(text: string) {
  return /\[removed\]|removed by(?: Reddit| (?:the )?moderat)|awaiting moderator|pending (?:moderator )?approval/i.test(
    text,
  );
}

export function publicRedditReceiptUrl(address: string) {
  const url = new URL(address);
  if (
    !["old.reddit.com", "www.reddit.com"].includes(url.hostname) ||
    !url.pathname.includes("/comments/")
  )
    throw new Error("Public verification requires a Reddit post permalink");
  url.hostname = "www.reddit.com";
  const parts = url.pathname.split("/").filter(Boolean);
  const commentId = parts[5];
  if (
    commentId !== undefined &&
    parts.length === 6 &&
    parts[0] === "r" &&
    parts[2] === "comments" &&
    /^[a-z0-9]+$/.test(commentId)
  ) {
    parts[4] = "comment";
    url.pathname = `/${parts.join("/")}/`;
  }
  url.search = "";
  url.hash = "";
  return url.href;
}

async function readRenderedRedditComment(browser: PromotionBrowser) {
  const deadline = Date.now() + 25_000;
  for (;;) {
    try {
      return await browser.readRedditCommentReceipt();
    } catch (error) {
      if (!isPageNotReady(error) || Date.now() >= deadline) throw error;
      await Bun.sleep(250);
    }
  }
}

/**
 * A post held for moderators opens by its link but is not in the feed. Only a
 * feed that reaches past the post's time can show that it is missing.
 */
export async function redditFeedOmitsPost(
  browser: Pick<PromotionBrowser, "open" | "readRedditPublicFeed">,
  postUrl: string,
  publishedAt: string,
): Promise<boolean> {
  const [, community, , postId] = new URL(postUrl).pathname
    .split("/")
    .filter(Boolean);
  if (community === undefined || postId === undefined)
    throw new Error("Reddit feed check requires a post permalink");
  await browser.open(`https://www.reddit.com/r/${community}/new/`);
  const deadline = Date.now() + 15_000;
  let posts = RedditPublicFeedSchema.parse(
    await browser.readRedditPublicFeed(),
  );
  while (posts.length === 0 && Date.now() < deadline) {
    await Bun.sleep(250);
    posts = RedditPublicFeedSchema.parse(await browser.readRedditPublicFeed());
  }
  const oldest = posts.at(-1);
  return (
    oldest !== undefined &&
    Date.parse(oldest.createdAt) < Date.parse(publishedAt) &&
    !posts.some((post) => post.id === postId)
  );
}

/** A new browser profile has no account session: author-only visibility is insufficient. */
export async function capturePublicRedditReceipt(input: {
  target: PromotionTarget;
  url: string;
  baseUrl: string;
  token: string;
  signal: AbortSignal;
  saveEvidence: (bytes: Uint8Array) => Promise<string>;
  expectedQuote: string;
  beforeRedditNavigation?: (() => Promise<void>) | undefined;
  /** Also look for the post in its community's feed, where a held post is missing. */
  checkFeed?: boolean | undefined;
}) {
  const browser = new PromotionBrowser(
    input.target,
    { baseUrl: input.baseUrl, token: input.token },
    {
      signal: input.signal,
      temporaryProfile: true,
      ...(input.beforeRedditNavigation === undefined
        ? {}
        : { beforeRedditNavigation: input.beforeRedditNavigation }),
    },
  );
  try {
    const publicUrl = publicRedditReceiptUrl(input.url);
    await browser.open(publicUrl);
    if (input.target.action === "reply") {
      const page = await readRenderedRedditComment(browser);
      if (!promotionObservationText(page.text).includes(input.expectedQuote))
        throw new Error(
          "Anonymous Reddit reply verification did not render the selected comment",
        );
      const screenshotKey = await input.saveEvidence(
        await browser.screenshot(),
      );
      return {
        ...page,
        url: publicRedditReceiptUrl(page.url),
        screenshotKey,
        removed: false,
        missingFromFeed: false,
      };
    }
    const deadline = Date.now() + 15_000;
    for (;;) {
      const page = await browser
        .snapshot({ selector: "shreddit-post" })
        .catch((error: unknown) => {
          if (isPageNotReady(error) && Date.now() < deadline) return null;
          throw error;
        });
      if (page === null) {
        await Bun.sleep(250);
        continue;
      }
      const removed = publicRedditRemoval(promotionObservationText(page.text));
      if (
        removed ||
        (page.publishedAt !== null &&
          promotionObservationText(page.text).includes(input.expectedQuote))
      ) {
        const screenshotKey = await input.saveEvidence(
          await browser.screenshot(),
        );
        const url = publicRedditReceiptUrl(page.url);
        const missingFromFeed =
          input.checkFeed === true &&
          !removed &&
          page.publishedAt !== null &&
          (await redditFeedOmitsPost(browser, url, page.publishedAt));
        return { ...page, url, screenshotKey, removed, missingFromFeed };
      }
      if (Date.now() >= deadline)
        throw new Error(
          "Anonymous Reddit verification did not render a post or moderation result",
        );
      await Bun.sleep(250);
    }
  } catch (error: unknown) {
    await reportPageFailure(browser, error);
    throw error;
  } finally {
    await browser.close();
  }
}
