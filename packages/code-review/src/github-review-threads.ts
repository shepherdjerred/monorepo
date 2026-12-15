/**
 * Reading the PR's review threads off GitHub's GraphQL API and normalising each
 * one into a {@link ReviewThread}. Kept apart from the completion strategies it
 * feeds: this is the shape of GitHub's payload, not a decision about it.
 */

import { isProviderAuthor } from "./identity.ts";
import {
  arrayField,
  asRecord,
  boolField,
  numberField,
  recordField,
  stringField,
} from "./github-http.ts";
import type { ReviewProvider, ReviewThread } from "./types.ts";

/**
 * Append the findings a provider renders only in its own review bodies
 * (CodeRabbit's outside-diff sections) to the parsed threads, ahead of
 * attribution. Providers without a body parser contribute nothing. Each
 * finding carries its review, so attribution places it in the same ordinal
 * space as the addressable threads and the merge step can collapse a finding
 * with its thread copy.
 */
export function appendReviewBodyFindings(
  parsed: ParsedReviewThread[],
  providerReviews: readonly ProviderReview[],
  provider: ReviewProvider,
  head: string | null,
): void {
  const parseBodies = provider.parseReviewBodyFindings;
  if (parseBodies === null) return;
  // Dismissed reviews are out: completion ignores them, so a dismissed
  // re-review must neither contribute findings nor supersede the still-live
  // ones — otherwise a dismissal would silently retire a P0 a clean sibling
  // could then pass over.
  const snapshots = providerReviews
    .filter(
      (review) =>
        isProviderAuthor(provider, review.authorLogin) &&
        review.state !== "DISMISSED",
    )
    .map((review) => ({
      id: review.id,
      submittedAt: review.submittedAt,
      body: review.body,
      commitOid: review.commitOid,
    }));
  // Only the latest review OF THE HEAD supersedes: SHAs carry no order, so a
  // delayed review of another commit — submitted after the head review yet
  // reading older code — never retires the head verdict, and it cannot
  // resurrect a P0 the head review already cleared. With no orderable head
  // review the provider has not spoken for this head, so everything stays
  // current and the gate waits rather than passes over an unreviewed head.
  // The latest review that read the head is its verdict. A timestamp tie
  // establishes no order, so a tied head leaves no verdict and everything
  // stays current.
  let verdictId: string | null = null;
  let verdictAt: string | null = null;
  for (const snapshot of snapshots) {
    if (
      head === null ||
      snapshot.commitOid !== head ||
      snapshot.submittedAt === null
    ) {
      continue;
    }
    if (verdictAt !== null && snapshot.submittedAt <= verdictAt) {
      if (snapshot.submittedAt === verdictAt) verdictId = null;
      continue;
    }
    verdictId = snapshot.id;
    verdictAt = snapshot.submittedAt;
  }
  for (const finding of parseBodies(snapshots)) {
    if (verdictId !== null && finding.reviewId !== verdictId) {
      finding.thread.isOutdated = true;
    }
    parsed.push({
      thread: finding.thread,
      review: {
        id: finding.reviewId,
        submittedAt: finding.reviewSubmittedAt,
      },
    });
  }
}

export const REVIEW_THREADS_QUERY = `
query($owner: String!, $name: String!, $number: Int!, $cursor: String) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) {
      headRefOid
      reviewThreads(first: 100, after: $cursor) {
        pageInfo { hasNextPage endCursor }
        nodes {
          id
          isResolved
          isOutdated
          path
          line
          comments(first: 1) {
            nodes {
              author { login }
              url
              body
              pullRequestReview { id submittedAt }
            }
          }
        }
      }
    }
  }
}`;

/**
 * A thread plus the review that opened it.
 *
 * The review is carried alongside rather than on {@link ReviewThread} because a
 * thread's `raisedInReview` ordinal cannot be known from the thread alone — it
 * depends on every other review on the pull request, so it is assigned by
 * {@link attributeRaisedInReview} once all pages have been read.
 */
export type ParsedReviewThread = {
  thread: ReviewThread;
  review: { id: string; submittedAt: string | null } | null;
};

/**
 * A provider review, including clean reviews that opened no threads. `body`
 * feeds providers whose findings live partly in the review itself
 * (CodeRabbit's outside-diff sections); `commitOid` ties a review to the head
 * it read without a second lookup.
 */
export type ProviderReview = {
  id: string;
  submittedAt: string | null;
  authorLogin: string | null;
  body: string | null;
  commitOid: string | null;
  /**
   * The GitHub review state (APPROVED, CHANGES_REQUESTED, COMMENTED,
   * DISMISSED, PENDING); null when the listing did not fetch it. Dismissed
   * reviews are excluded from body findings: completion ignores them, so a
   * dismissed re-review must neither contribute findings nor supersede the
   * still-live ones.
   */
  state: string | null;
};

export const REVIEW_REVIEWS_QUERY = `
query($owner: String!, $name: String!, $number: Int!, $cursor: String) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) {
      reviews(first: 100, after: $cursor) {
        pageInfo { hasNextPage endCursor }
        nodes {
          id
          submittedAt
          state
          body
          commit { oid }
          author { login }
        }
      }
    }
  }
}`;

export function parseReviewPage(payload: unknown): {
  reviews: ProviderReview[];
  hasNextPage: boolean;
  endCursor: string | null;
} {
  const payloadRecord = asRecord(payload);
  const data =
    payloadRecord === null ? null : recordField(payloadRecord, "data");
  const repository = data === null ? null : recordField(data, "repository");
  const pullRequest =
    repository === null ? null : recordField(repository, "pullRequest");
  if (pullRequest === null) {
    throw new Error(
      "GitHub GraphQL response did not include repository.pullRequest",
    );
  }
  const reviews = recordField(pullRequest, "reviews");
  if (reviews === null) {
    throw new Error("GitHub GraphQL response did not include reviews");
  }
  const parsed = arrayField(reviews, "nodes").flatMap((rawReview) => {
    const review = asRecord(rawReview);
    if (review === null) return [];
    const id = stringField(review, "id");
    if (id === null) return [];
    const author = recordField(review, "author");
    const commit = recordField(review, "commit");
    return [
      {
        id,
        submittedAt: stringField(review, "submittedAt"),
        authorLogin: author === null ? null : stringField(author, "login"),
        body: stringField(review, "body"),
        commitOid: commit === null ? null : stringField(commit, "oid"),
        state: stringField(review, "state"),
      },
    ];
  });
  const pageInfo = recordField(reviews, "pageInfo");
  return {
    reviews: parsed,
    hasNextPage: pageInfo !== null && boolField(pageInfo, "hasNextPage"),
    endCursor: pageInfo === null ? null : stringField(pageInfo, "endCursor"),
  };
}

/**
 * Provider-agnostic listing info for one review-threads page: the live head
 * plus pagination, without parsing any thread. Lets {@link fetchReviewListing}
 * paginate once for every provider instead of once per provider, so terminal
 * acceptance partitions a single snapshot.
 */
export function threadListingPageInfo(payload: unknown): {
  headRefOid: string | null;
  hasNextPage: boolean;
  endCursor: string | null;
} {
  const pullRequest = listingPullRequest(payload, "reviewThreads");
  const reviewThreads = recordField(pullRequest, "reviewThreads");
  if (reviewThreads === null) {
    throw new Error("GitHub GraphQL response did not include reviewThreads");
  }
  const pageInfo = recordField(reviewThreads, "pageInfo");
  return {
    headRefOid: stringField(pullRequest, "headRefOid"),
    hasNextPage: pageInfo !== null && boolField(pageInfo, "hasNextPage"),
    endCursor: pageInfo === null ? null : stringField(pageInfo, "endCursor"),
  };
}

/**
 * Provider-agnostic listing info for one reviews page, mirroring
 * {@link threadListingPageInfo}.
 */
export function reviewListingPageInfo(payload: unknown): {
  hasNextPage: boolean;
  endCursor: string | null;
} {
  const pullRequest = listingPullRequest(payload, "reviews");
  const reviews = recordField(pullRequest, "reviews");
  if (reviews === null) {
    throw new Error("GitHub GraphQL response did not include reviews");
  }
  const pageInfo = recordField(reviews, "pageInfo");
  return {
    hasNextPage: pageInfo !== null && boolField(pageInfo, "hasNextPage"),
    endCursor: pageInfo === null ? null : stringField(pageInfo, "endCursor"),
  };
}

function listingPullRequest(
  payload: unknown,
  connection: string,
): Record<string, unknown> {
  const payloadRecord = asRecord(payload);
  const data =
    payloadRecord === null ? null : recordField(payloadRecord, "data");
  const repository = data === null ? null : recordField(data, "repository");
  const pullRequest =
    repository === null ? null : recordField(repository, "pullRequest");
  if (pullRequest === null) {
    throw new Error(
      `GitHub GraphQL response did not include repository.pullRequest for ${connection}`,
    );
  }
  return pullRequest;
}

function parsePullRequestReviewRef(
  firstComment: Record<string, unknown>,
): ParsedReviewThread["review"] {
  const pullRequestReview = recordField(firstComment, "pullRequestReview");
  if (pullRequestReview === null) return null;
  const reviewId = stringField(pullRequestReview, "id");
  if (reviewId === null) return null;
  return {
    id: reviewId,
    submittedAt: stringField(pullRequestReview, "submittedAt"),
  };
}

function parseFirstThreadComment(
  node: Record<string, unknown>,
  provider: ReviewProvider,
): {
  authorLogin: string | null;
  url: string | null;
  priority: number | null;
  title: string | null;
  review: ParsedReviewThread["review"];
} {
  const comments = recordField(node, "comments");
  const commentNodes = comments === null ? [] : arrayField(comments, "nodes");
  const firstComment = asRecord(commentNodes[0]);
  if (firstComment === null) {
    return {
      authorLogin: null,
      url: null,
      priority: null,
      title: null,
      review: null,
    };
  }
  const author = recordField(firstComment, "author");
  const body = stringField(firstComment, "body");
  return {
    authorLogin: author === null ? null : stringField(author, "login"),
    url: stringField(firstComment, "url"),
    priority: provider.parseSeverity(body),
    // A thread is addressable, so a consumer *could* re-read it — but the
    // title is what identifies this finding as the same one the provider may
    // also have rendered into its review comment, which is what stops it
    // being counted twice.
    title: provider.parseFindingTitle?.(body) ?? null,
    review: parsePullRequestReviewRef(firstComment),
  };
}

function parseThreadNode(
  rawNode: unknown,
  provider: ReviewProvider,
): ParsedReviewThread | null {
  const node = asRecord(rawNode);
  if (node === null) return null;
  const first = parseFirstThreadComment(node, provider);
  return {
    thread: {
      authorLogin: first.authorLogin,
      isResolved: boolField(node, "isResolved"),
      isOutdated: boolField(node, "isOutdated"),
      path: stringField(node, "path"),
      line: numberField(node, "line"),
      url: first.url,
      priority: first.priority,
      title: first.title,
      threadId: stringField(node, "id"),
      commentId: null,
      // Assigned by attributeRaisedInReview once every page has been read.
      raisedInReview: null,
    },
    review: first.review,
  };
}

export function parseThreadPage(
  payload: unknown,
  provider: ReviewProvider,
): {
  headRefOid: string | null;
  threads: ParsedReviewThread[];
  hasNextPage: boolean;
  endCursor: string | null;
} {
  const payloadRecord = asRecord(payload);
  const data =
    payloadRecord === null ? null : recordField(payloadRecord, "data");
  const repository = data === null ? null : recordField(data, "repository");
  const pullRequest =
    repository === null ? null : recordField(repository, "pullRequest");
  if (pullRequest === null) {
    throw new Error(
      "GitHub GraphQL response did not include repository.pullRequest",
    );
  }
  const reviewThreads = recordField(pullRequest, "reviewThreads");
  if (reviewThreads === null) {
    throw new Error("GitHub GraphQL response did not include reviewThreads");
  }

  const threads: ParsedReviewThread[] = [];
  for (const rawNode of arrayField(reviewThreads, "nodes")) {
    const parsed = parseThreadNode(rawNode, provider);
    if (parsed !== null) threads.push(parsed);
  }

  const pageInfo = recordField(reviewThreads, "pageInfo");
  return {
    headRefOid: stringField(pullRequest, "headRefOid"),
    threads,
    hasNextPage: pageInfo !== null && boolField(pageInfo, "hasNextPage"),
    endCursor: pageInfo === null ? null : stringField(pageInfo, "endCursor"),
  };
}

/**
 * Assign each thread the review that raised it, as an ordinal plus whether that
 * review also carried a blocking-severity finding. `providerReviews` includes
 * clean reviews with no threads, so a later finding cannot be misclassified as
 * a first-review finding just because the first review was clean.
 *
 * Only the active provider's own reviews are counted, so a human review left
 * between two provider reviews cannot shift the ordinals and silently turn a
 * first-review finding into a later-review one.
 *
 * Reviews are ordered by `submittedAt`. GitHub reports null for a review that
 * was never submitted; those sort last and keep a stable relative order, which
 * is the conservative choice — a finding that cannot be placed early is treated
 * as late, and the caller's policy already fails such findings closed.
 */
type ReviewGroup = {
  submittedAt: string | null;
  seenAt: number;
  threads: ReviewThread[];
};

function compareReviewGroups(left: ReviewGroup, right: ReviewGroup): number {
  if (left.submittedAt === right.submittedAt) return left.seenAt - right.seenAt;
  if (left.submittedAt === null) return 1;
  return right.submittedAt === null
    ? -1
    : left.submittedAt.localeCompare(right.submittedAt);
}

function recordThreadInGroups(
  groups: Map<string, ReviewGroup>,
  entry: ParsedReviewThread,
  index: number,
  provider: ReviewProvider,
): void {
  if (entry.review === null) return;
  if (!isProviderAuthor(provider, entry.thread.authorLogin)) return;
  const existing = groups.get(entry.review.id);
  if (existing === undefined) {
    groups.set(entry.review.id, {
      submittedAt: entry.review.submittedAt,
      seenAt: index,
      threads: [entry.thread],
    });
    return;
  }
  if (existing.submittedAt === null && entry.review.submittedAt !== null) {
    existing.submittedAt = entry.review.submittedAt;
  }
  existing.threads.push(entry.thread);
}

export function attributeRaisedInReview(
  parsed: readonly ParsedReviewThread[],
  provider: ReviewProvider,
  alwaysBlockingPriority: number,
  providerReviews: readonly ProviderReview[] = [],
): ReviewThread[] {
  const groups = new Map<string, ReviewGroup>();
  for (const [index, review] of providerReviews.entries()) {
    if (!isProviderAuthor(provider, review.authorLogin)) continue;
    groups.set(review.id, {
      submittedAt: review.submittedAt,
      seenAt: index,
      threads: [],
    });
  }
  for (const [index, entry] of parsed.entries()) {
    recordThreadInGroups(groups, entry, index, provider);
  }

  const ordered = [...groups.values()].sort(compareReviewGroups);

  for (const [index, group] of ordered.entries()) {
    const hadBlockingSeverity = group.threads.some(
      (thread) =>
        thread.priority !== null && thread.priority <= alwaysBlockingPriority,
    );
    for (const thread of group.threads) {
      thread.raisedInReview = { ordinal: index + 1, hadBlockingSeverity };
    }
  }

  return parsed.map((entry) => entry.thread);
}
