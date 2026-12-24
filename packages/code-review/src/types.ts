/**
 * Provider-neutral types for the PR code-review gate.
 *
 * A "review provider" is whatever bot posts code-review feedback on a PR
 * (Greptile, Codex, CodeRabbit, a homegrown reviewer, …). The gate and the
 * pr-babysit bot both reason about the same three things — who authored a
 * review thread, how severe it is, and whether the provider has finished
 * reviewing the head commit — so those live here as one shared vocabulary
 * rather than being re-hardcoded per consumer.
 */

import type { CompletionSignal } from "./signal.ts";

/** Review-comment severities, most-severe first (index 0 = most severe). */
export const REVIEW_SEVERITIES = ["P0", "P1", "P2", "P3"] as const;
export type ReviewSeverity = (typeof REVIEW_SEVERITIES)[number];

/**
 * Coarse review state for a specific head commit:
 * - `reviewing`: the provider has not finished reviewing this commit yet.
 * - `errored`: the provider's review job failed/was cancelled (thread state
 *   cannot be trusted; the reviewer must re-trigger it).
 * - `reviewed`: the provider finished reviewing this commit (with or without
 *   findings). A deliberate skip (nothing reviewable) also lands here.
 */
export type ReviewState = "reviewing" | "reviewed" | "errored";

/** The gate's decision for one evaluation pass. */
export type GateDecision =
  | { state: "waiting"; message: string }
  | { state: "passed"; message: string }
  | {
      state: "failed";
      message: string;
      /**
       * The provider's declared block slug when it could not review at all
       * (quota exhaustion), else null. A blocked failure exits with
       * `REVIEW_GATE_BLOCKED_EXIT_CODE` so CI can soft-fail on it alone.
       */
      blockedReason: string | null;
    };

/** GitHub's validated author identity for a pull request. */
export type PullRequestAuthor = {
  login: string;
  type: string;
};

/**
 * A PR review thread, normalised from the GitHub GraphQL `reviewThreads`
 * connection. `priority` is the numeric severity level (0..3, lower = more
 * severe) parsed from the first comment's body via the provider's badge
 * parser, or `null` when the comment carries no severity badge.
 */
export type ReviewThread = {
  authorLogin: string | null;
  isResolved: boolean;
  isOutdated: boolean;
  path: string | null;
  line: number | null;
  url: string | null;
  priority: number | null;
  /**
   * What the finding says. Without it a consumer is left with a path and a diff
   * anchor, which name a file rather than the problem — so it is populated for
   * BOTH surfaces: parsed out of the persistent issue comment for findings that
   * live there, and parsed from the first comment's body (via
   * {@link ReviewProvider.parseFindingTitle}) for addressable GitHub threads.
   * `null` only when the provider cannot recognise a title.
   */
  title: string | null;
  /**
   * GraphQL node id of the review thread, for consumers that resolve it.
   * `null` for findings parsed out of an issue comment, which are not threads.
   */
  threadId: string | null;
  /**
   * REST id of the issue comment a finding was parsed out of, for consumers
   * that edit it. `null` for real review threads.
   */
  commentId: number | null;
  /**
   * The provider review that raised this finding: its 1-based position among
   * that provider's reviews on the pull request, and whether that same review
   * also carried a finding at or above the blocking severity.
   *
   * This is what lets a severity threshold be bound to *when a finding was
   * raised* rather than to the current round. Binding it to the round
   * degenerates: the gate blocks on unresolved threads, so lowering the
   * threshold after round 1 also unblocks every round-1 finding, and any
   * throwaway push clears the sweep.
   *
   * `null` means "cannot be attributed" — a finding parsed out of a provider's
   * issue comment that never merged with an addressable thread copy. Consumers
   * MUST treat null as blocking; reading it as advisory would let exactly the
   * findings the parser understands least escape the gate.
   */
  raisedInReview: RaisedInReview | null;
};

/** Where a finding was raised, for severity policies that depend on it. */
export type RaisedInReview = {
  /** 1-based position of the raising review among the provider's reviews. */
  ordinal: number;
  /** Whether that same review also carried a blocking-severity finding. */
  hadBlockingSeverity: boolean;
};

/** A provider-authored issue comment used as a review completion signal. */
export type ReviewIssueComment = {
  body: string;
  updatedAt: string | null;
  url: string | null;
  /**
   * REST id of the comment, carried onto every finding parsed out of it so a
   * consumer can address the comment it must edit. `null` when unavailable.
   */
  id: number | null;
};

/**
 * How the gate learns that a provider has finished reviewing the head commit.
 *
 * - `check-run`: the provider posts a GitHub check-run whose name matches
 *   `namePattern` on every reviewed commit (Greptile with `statusCheck:true`).
 *   The check-run's presence+conclusion IS the completion signal.
 * - `review-at-head`: the provider posts a PR *review* object; it has reviewed
 *   the head once its latest review's `commit_id === head`. Providers in this
 *   mode leave no artifact on a clean PR, so `cleanSignal` says how to detect
 *   "reviewed, nothing to flag" — currently a 👍 reaction from the provider
 *   (Codex), or `"none"` when the provider always posts a review object and a
 *   missing review means "not reviewed yet". A provider may instead declare a
 *   parser for an explicitly completed, clean comment naming the reviewed SHA.
 * - `issue-comment`: the provider maintains findings in a review issue comment
 *   and posts an independent acknowledgement naming each reviewed head. A
 *   clean review with no acknowledgement falls back to the comment's
 *   `updated_at`, bound against the head's push time (Qodo).
 */
export type CompletionStrategy =
  | { kind: "check-run"; namePattern: RegExp }
  | {
      kind: "review-at-head";
      cleanSignal:
        | "thumbsup-reaction"
        | "none"
        | {
            marker: string;
            /**
             * The reviewed commit the comment names — the full SHA or an
             * abbreviation of at least seven characters — or null when the
             * comment is not a completed, clean review.
             */
            parseReviewedHead: (body: string) => string | null;
            /**
             * Also accept the provider's head-bound 👍 reaction, for a
             * provider that signals a clean review either way (Codex).
             */
            alsoThumbsUpReaction?: boolean;
          };
    }
  | {
      kind: "issue-comment";
      marker: string;
      /**
       * A second provider-authored comment, posted only once a re-review of a
       * named commit has finished. The review comment itself cannot carry that
       * signal: providers rewrite its links to the new head within seconds of a
       * push, long before re-reading the code, and providers whose links are
       * PR-relative name no commit at all. Comments containing this marker are
       * read for the commit they name and never for findings.
       */
      acknowledgement: { marker: string };
      /**
       * A placeholder the provider substitutes for its rendered review while a
       * re-review runs. It carries `marker` but declares no findings, so
       * reading it as the review comment fails the gate on a review that has
       * not been written yet. `null` for providers that post no placeholder.
       */
      inProgress: { marker: string } | null;
      /**
       * Parse the findings the provider renders in that comment. Required
       * here rather than optional on the provider: a provider whose findings
       * live in a comment nobody can parse reads as a finding-free review, so
       * the timestamp fallback would call it reviewed and its findings would
       * never reach the gate. Declaring it alongside the strategy makes that
       * combination unrepresentable instead of a fail-open misconfiguration.
       */
      parseFindings: (comment: ReviewIssueComment) => readonly ReviewThread[];
    };

/**
 * How a provider signals it deliberately skipped review (no reviewable files,
 * too many files, excluded author). Detected on issue-level comments authored
 * by the provider that contain `marker`; the first matching `reasons` entry
 * names the reason. `null` for providers with no skip mechanism.
 */
export type SkipStrategy = {
  marker: string;
  reasons: readonly { readonly match: string; readonly reason: string }[];
};

/**
 * How a provider signals it cannot review at all right now (quota/usage-limit
 * exhaustion). Detected on issue-level comments authored by the provider that
 * contain every `matches` entry and postdate the head push. Unlike a skip this
 * is a FAILING terminal state — no review happened, so the gate fails fast with
 * `remediation` instead of polling to its deadline. `null` for providers with
 * no such signal.
 */
export type BlockedSignalStrategy = {
  /** Every entry must appear in the comment body for it to count. */
  matches: readonly string[];
  /** Short slug carried on the result, e.g. `"usage-limited"`. */
  reason: string;
  /**
   * What the operator must do, rendered in the gate failure (capitalised, no
   * trailing punctuation — the gate frames it with the provider and head).
   */
  remediation: string;
};

/**
 * How to explicitly ask a provider to (re-)review the current head, or `null`
 * when the provider reviews automatically and needs no trigger comment.
 *
 * Only the trigger command itself, because the rest of the comment — the
 * visible "this is CI, not a person" line and the hidden idempotency marker —
 * is assembled by `buildReviewRequestBody`. A provider that assembled its own
 * body could omit the marker, and a request without one is posted again on
 * every poll.
 */
export type ReviewRequestStrategy = {
  /** The provider's trigger phrase, e.g. `"@codex review"`. */
  command: string;
};

/**
 * One provider review with the body needed to parse findings that live only
 * in the review itself (never as addressable threads). A structural subset of
 * `ProviderReview` so the GitHub layer can pass its own records straight in.
 */
export type ProviderReviewSnapshot = {
  id: string;
  submittedAt: string | null;
  body: string | null;
  /** The full SHA of the commit the review read; null when unknown. */
  commitOid: string | null;
};

/**
 * A finding parsed out of a provider review body, still needing review
 * attribution. `thread.raisedInReview` must be null here: the caller assigns
 * the ordinal in the same pass as the addressable threads, so a body finding
 * and its thread copy share one review position.
 */
export type UnattributedBodyFinding = {
  thread: ReviewThread;
  reviewId: string;
  reviewSubmittedAt: string | null;
  /** The commit the finding's review read; null when unknown. */
  reviewCommitOid: string | null;
};

/** A registered code-review provider. */
export type ReviewProvider = {
  /** Stable id used in config/metrics/logs, e.g. `"greptile"`, `"codex"`. */
  id: string;
  /** Human-facing name for gate messages, e.g. `"Greptile"`, `"Codex"`. */
  displayName: string;
  /** Whether the provider starts a review automatically when a head is pushed. */
  startsReviewOnPush: boolean;
  /**
   * Whether bot-authored pull requests need this provider's normal review.
   * `skip` is an explicit provider capability for reviewers that cannot emit
   * a completion signal for GitHub bot authors; providers default closed by
   * having to declare `review`.
   */
  botAuthoredPullRequestPolicy: "review" | "skip";
  /** Optional allowlist when only specific bot-authored PRs are reviewable. */
  botAuthorAllowlist?: readonly string[];
  /**
   * The complete GitHub login(s) this provider posts as (the GraphQL bare slug,
   * e.g. `greptile-apps` / `chatgpt-codex-connector`). Matched EXACTLY
   * (case-insensitive) after stripping the REST `[bot]` suffix — never by
   * substring, so a look-alike login cannot impersonate the provider.
   */
  authorLogins: readonly string[];
  /** Parse the severity level (0..3) from a review comment body, or null. */
  parseSeverity: (body: string | null) => number | null;
  /**
   * Parse the finding's title out of a review thread's first comment body, or
   * `null` when the provider renders no recognisable title. Findings parsed
   * from an issue comment already carry their title; this is what lets an
   * addressable GitHub thread carry one too, which is what makes the two
   * surfaces comparable. `null` for providers that do not render titles.
   */
  parseFindingTitle: ((body: string | null) => string | null) | null;
  /**
   * A stable key identifying the underlying finding, used to collapse the
   * copies a provider posts to more than one surface into a single finding.
   *
   * Returning `null` means "cannot identify this one", and a null key NEVER
   * merges — an unrecognised finding is counted on its own rather than silently
   * folded into another. `null` for providers that post each finding once.
   */
  findingKey: ((thread: ReviewThread) => string | null) | null;
  /**
   * Parse findings that live only in the provider's review bodies — findings
   * the platform would not let it post inline (CodeRabbit's "outside diff
   * range" sections). The caller attributes each finding to its review in the
   * same ordinal space as the addressable threads and merges thread/body
   * copies via {@link ReviewProvider.findingKey}. `null` for providers whose
   * every finding is an addressable thread. Only findings with a recognised
   * severity may be emitted; severity-less sections (nitpicks) never block and
   * must not inflate finding counts.
   */
  parseReviewBodyFindings:
    | ((
        reviews: readonly ProviderReviewSnapshot[],
      ) => readonly UnattributedBodyFinding[])
    | null;
  /** How the gate detects the provider finished reviewing the head commit. */
  completion: CompletionStrategy;
  /** How the provider signals a deliberate skip, or null if it has none. */
  detectSkip: SkipStrategy | null;
  /**
   * How the provider signals it cannot review right now (quota exhaustion),
   * or null if it has no such signal. A matched block fails the gate — it is
   * never a pass, because no review happened.
   */
  detectBlocked: readonly BlockedSignalStrategy[] | null;
  /**
   * How to explicitly request a head review, or `null` when the provider
   * reviews automatically. Consumers that trigger reviews (e.g. the PR-fleet
   * controller after publishing a fix) must use this rather than hard-coding a
   * single provider's mention, so requesting the wrong bot cannot happen.
   */
  requestReview: ReviewRequestStrategy | null;
};

/** What one resolution of a provider's review of the head commit found. */
export type ReviewStateResult = {
  state: ReviewState;
  completionSignal: CompletionSignal;
  /** Commit the provider most recently reviewed, when known. */
  reviewedCommit: string | null;
  /** ISO time of that review/reaction, when known. */
  reviewedAt: string | null;
  /**
   * A clean 👍 reaction exists but could not be bound to the current head (it
   * predates the head push, or the push time is unknown), so it did NOT satisfy
   * the gate. Telemetry only — the `state` already reflects the non-pass.
   */
  staleReaction: boolean;
  /**
   * The provider's persistent issue comment, for issue-comment providers only.
   * Carried so `fetchReviewThreads` can reuse this poll iteration's fetch
   * instead of paginating the whole comment history a second time.
   * `undefined` means "not fetched"; `null` means "fetched, none found".
   */
  issueComment?: ReviewIssueComment | null;
  /** Provider skip reason (check-run providers only), or null. */
  skipReason: string | null;
  /**
   * Provider-side block slug (e.g. `"usage-limited"`), or null. Set only with
   * `state: "errored"`: no review happened, so the gate fails fast with the
   * provider's remediation instead of polling to its deadline.
   */
  blockedReason: string | null;
  /**
   * The provider already finished a review of an earlier commit of this pull
   * request. After that first round the gate blocks only on P0 findings and
   * never waits on this provider again (see `evaluateMultiGate`). Resolved for
   * `review-at-head` providers; absent means no earlier round is known.
   */
  priorRound?: boolean;
};
