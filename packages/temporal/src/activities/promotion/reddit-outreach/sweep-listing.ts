import type { RedditOutreachReason } from "@shepherdjerred/ops-model/promotion/reddit-outreach.ts";
import type { RedditFeedPost } from "#activities/promotion/reddit-discovery/browser-reader.ts";
import type { PromotionStore } from "#activities/promotion/store.ts";
import { REDDIT_OUTREACH_ACCOUNT } from "./browser-session.ts";
import {
  isContactableRedditAuthor,
  readRedditAuthorContact,
  readRedditReplyRecord,
} from "./ledger.ts";

function canScreen(post: RedditFeedPost) {
  return (
    !post.removed &&
    !post.archived &&
    !post.locked &&
    !post.over18 &&
    !post.sticky &&
    post.author.toLowerCase() !== REDDIT_OUTREACH_ACCOUNT &&
    isContactableRedditAuthor(post.author) &&
    !/^advertising$/i.test(post.flair ?? "")
  );
}

type ListingRejection = {
  reason: RedditOutreachReason;
  /** Audit text; the reason itself unless a clearer explanation applies. */
  detail: string;
};

const skip = (
  reason: RedditOutreachReason,
  detail: string = reason,
): ListingRejection => ({ reason, detail });

/**
 * Reject from listing data alone, before any thread read. Each Reddit user is
 * contacted at most once: across sweeps through the durable author index, and
 * within a sweep (including previews, which never write it) through
 * `draftedAuthors`.
 */
export async function listingRejection(
  {
    store,
    draftedAuthors,
  }: { store: PromotionStore; draftedAuthors: ReadonlySet<string> },
  post: RedditFeedPost,
): Promise<ListingRejection | undefined> {
  if (!canScreen(post)) return skip("listing-ineligible");
  if (draftedAuthors.has(post.author.toLowerCase()))
    return skip(
      "already-handled",
      "Already drafted for this Reddit user in this sweep",
    );
  if ((await readRedditReplyRecord(store, post.id)) !== undefined)
    return skip("already-handled");
  if ((await readRedditAuthorContact(store, post.author)) !== undefined)
    return skip("already-handled", "Already replied to this Reddit user");
  return;
}
