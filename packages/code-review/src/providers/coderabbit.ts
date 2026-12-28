import type {
  ProviderReviewSnapshot,
  ReviewProvider,
  ReviewThread,
  UnattributedBodyFinding,
} from "../types.ts";
import { z } from "zod";

/**
 * CodeRabbit (`coderabbitai` GitHub app) — reviewed this repository May 2026
 * (PRs #915–#924), then removed dashboard-side; no repo config ever existed.
 *
 * Completion: CodeRabbit posts a `COMMENTED` PR review per reviewed commit and
 * re-reviews on push, like Codex — but unlike Codex it always posts a review
 * object for findings. Clean reviews can instead finish in the walkthrough
 * comment (PR #3364): its final coverage metadata names the reviewed head.
 *
 * Findings live on two surfaces with identical badge markup: addressable
 * inline threads, and "outside diff range" sections in the review body for
 * findings the platform would not let it post inline. Nitpick sections carry
 * no severity badge and never block. The walkthrough, pre-merge checks, and
 * rate-limit notices live in issue comments and are never findings.
 */

export const CODERABBIT_LOGIN = "coderabbitai";

/**
 * A finding's badge line, inline or in a review body:
 *   `_⚠️ Potential issue_ | _🟠 Major_ | _⚡ Quick win_`
 *   `` `57-60`: _⚠️ Potential issue_ | _🟡 Minor_ | _⚡ Quick win_ ``
 * Nitpick lines (`` `5-11`: _⚡ Quick win_ ``) carry no severity and parse to
 * null. The emoji+level pair is the whole matcher: bare words like "Major" in
 * prose must not count.
 */
const CODERABBIT_SEVERITY_RE = /_(?:🔴\s*Critical|🟠\s*Major|🟡\s*Minor)_/u;

const COVERAGE_MARKER = "<!-- final_review_risk_coverage:";
const CoverageSchema = z.object({
  sourceCommitId: z.string().regex(/^[0-9a-f]{40}$/u),
  coveredCommitId: z.string().regex(/^[0-9a-f]{40}$/u),
  kind: z.literal("reviewed"),
});

const CLEAN_RESULT =
  "No actionable comments were generated in the recent review.";

function hasCleanResult(body: string): boolean {
  // Count both ends, including unmatched markers. In #7547 the new status
  // precedes a separate, non-verdict "Recent review info" panel.
  const markers = body.split("<!-- recent_review").length - 1;
  const recent =
    /<!-- recent_review_start -->([\s\S]*?)<!-- recent_review_end -->/u.exec(
      body,
    );
  const status =
    /<!-- recent_review_status_start -->([\s\S]*?)<!-- recent_review_status_end -->/u.exec(
      body,
    );
  if (status === null)
    return markers === 2 && recent?.[1]?.includes(CLEAN_RESULT) === true;
  if (status[1]?.trim() !== CLEAN_RESULT) return false;
  if (recent === null) return markers === 2;
  const summary = /<summary>([^\r\n]*?)<\/summary>/u.exec(recent[1] ?? "");
  return (
    markers === 4 &&
    status.index < recent.index &&
    summary?.[1]?.replaceAll(/<[^>]*>/gu, "").trim() === "Recent review info" &&
    !/actionable comments/iu.test(recent[0])
  );
}

/** A walkthrough or rewritten commit links alone do not prove completion. */
export function parseCoderabbitCleanHead(body: string): string | null {
  if (CODERABBIT_SEVERITY_RE.test(body)) return null;
  if (body.split(COVERAGE_MARKER).length !== 2 || !hasCleanResult(body))
    return null;
  const matches = [
    ...body.matchAll(/<!-- final_review_risk_coverage:(.*?) -->/gu),
  ];
  if (matches.length !== 1) return null;
  const encoded = matches[0]?.[1];
  if (encoded === undefined) return null;
  let raw: unknown;
  try {
    raw = JSON.parse(encoded);
  } catch {
    return null;
  }
  const parsed = CoverageSchema.safeParse(raw);
  return parsed.success &&
    parsed.data.sourceCommitId === parsed.data.coveredCommitId
    ? parsed.data.coveredCommitId
    : null;
}

/** The bold title on the line after the badge line. */
const CODERABBIT_TITLE_RE = /\*\*([^*]+)\*\*/u;

/**
 * The start of one finding's badge line. The optional backticked line range
 * only appears in review bodies (inline threads already know their line).
 */
const CODERABBIT_BADGE_LINE_RE =
  /^(?:`(\d+)(?:-\d+)?`:\s*)?_[^_\n]+_ \| _(🔴\s*Critical|🟠\s*Major|🟡\s*Minor)_/gmu;

/** A per-file section header: `<summary>path/to/file.ts (2)</summary>`. */
const CODERABBIT_FILE_SECTION_RE = /<summary>([^<>]*?) \(\d+\)<\/summary>/gu;

const CODERABBIT_PRIORITIES = new Map([
  ["🔴 Critical", 0],
  ["🟠 Major", 1],
  ["🟡 Minor", 2],
]);

export function parseCoderabbitSeverity(body: string | null): number | null {
  if (body === null) return null;
  const match = CODERABBIT_SEVERITY_RE.exec(body);
  if (match === null) return null;
  const badge = match[0].slice(1, -1);
  for (const [label, priority] of CODERABBIT_PRIORITIES) {
    if (badge.replaceAll(/\s+/gu, " ") === label) return priority;
  }
  return null;
}

/** The bold title after the badge line; null when the body renders none. */
export function parseCoderabbitFindingTitle(
  body: string | null,
): string | null {
  if (body === null) return null;
  const badgeIndex = body.search(/_\s*\|/u);
  const titleMatch = CODERABBIT_TITLE_RE.exec(
    badgeIndex === -1 ? body : body.slice(badgeIndex),
  );
  const title = titleMatch?.[1]?.trim();
  return title === undefined || title === "" ? null : title;
}

function normalizeFindingKeyPart(value: string): string {
  return value.toLowerCase().replaceAll(/\s+/gu, " ").trim();
}

/**
 * Collapse an inline thread with its review-body copy: same file, same
 * headline, same review round. Line numbers stay out of the key — the body
 * cites a range start while the thread may be file-level — and a null path
 * or title never merges. The round matters: without it, the same headline
 * re-raised on the same file in a later round would fold into the earlier
 * finding, and resolving either copy would hide the other — including a new
 * P0. Attribution groups both copies under their shared review id, so
 * same-round copies keep the same ordinal and still merge.
 */
export function coderabbitFindingKey(thread: ReviewThread): string | null {
  if (thread.path === null || thread.title === null) return null;
  const path = normalizeFindingKeyPart(thread.path);
  const title = normalizeFindingKeyPart(thread.title);
  if (path === "" || title === "") return null;
  const round = thread.raisedInReview?.ordinal ?? "unattributed";
  return `${path}::${title}::${String(round)}`;
}

type BodyChunk = {
  index: number;
  line: number | null;
  priority: number;
  title: string | null;
};

/** Split a review body at each badged finding's badge line. */
function splitBodyFindings(body: string): BodyChunk[] {
  const starts: { index: number; line: number | null; priority: number }[] = [];
  for (const match of body.matchAll(CODERABBIT_BADGE_LINE_RE)) {
    const badge = match[2];
    if (badge === undefined) continue;
    // Normalized here, stored, and reused below: the raw badge may carry
    // extra whitespace ("🔴  Critical") that the priorities map would miss,
    // silently downgrading an outside-diff P0 to a P2.
    const priority = CODERABBIT_PRIORITIES.get(badge.replaceAll(/\s+/gu, " "));
    if (priority === undefined) continue;
    const line = match[1] === undefined ? null : Number.parseInt(match[1], 10);
    starts.push({
      index: match.index,
      line: Number.isInteger(line) ? line : null,
      priority,
    });
  }
  return starts.map((start, i) => {
    const end = starts[i + 1]?.index ?? body.length;
    const rawTitle = CODERABBIT_TITLE_RE.exec(
      body.slice(start.index, end),
    )?.[1]?.trim();
    return {
      index: start.index,
      line: start.line,
      priority: start.priority,
      title: rawTitle === undefined || rawTitle === "" ? null : rawTitle,
    };
  });
}

/** The file path of the nearest preceding per-file section header. */
function pathForChunk(body: string, chunkIndex: number): string | null {
  let path: string | null = null;
  for (const match of body.matchAll(CODERABBIT_FILE_SECTION_RE)) {
    if (match.index > chunkIndex) break;
    // Section headers also introduce prompt and summary blocks ("⚠️ Outside
    // diff range comments", "🧹 Nitpick comments"); those contain spaces.
    // A file header is either a slash path (which may itself contain
    // spaces) or a single whitespace-free token (root-level files like
    // package.json, which CodeRabbit also renders per-file).
    const header = match[1]?.trim();
    path =
      header !== undefined &&
      header !== "" &&
      (header.includes("/") || !/\s/u.test(header))
        ? header
        : null;
  }
  return path;
}

/**
 * Parse the badged findings out of provider review bodies. Nitpick sections
 * carry no severity badge, so the badge-anchored split skips them: they never
 * block and must not inflate finding counts. Attribution is the caller's job;
 * every thread here carries its review so ordinals stay in one space.
 */
export function parseCoderabbitReviewBodies(
  reviews: readonly ProviderReviewSnapshot[],
): UnattributedBodyFinding[] {
  const findings: UnattributedBodyFinding[] = [];
  for (const review of reviews) {
    if (review.body === null) continue;
    for (const chunk of splitBodyFindings(review.body)) {
      findings.push({
        thread: {
          authorLogin: CODERABBIT_LOGIN,
          isResolved: false,
          isOutdated: false,
          path: pathForChunk(review.body, chunk.index),
          line: chunk.line,
          url: null,
          priority: chunk.priority,
          title: chunk.title,
          threadId: null,
          commentId: null,
          raisedInReview: null,
        },
        reviewId: review.id,
        reviewSubmittedAt: review.submittedAt,
        reviewCommitOid: review.commitOid,
      });
    }
  }
  return findings;
}

/** True when a GitHub commit status represents CodeRabbit's rate limit block. */
export function isCoderabbitRateLimitedStatus(
  context: string | null,
  description: string | null,
): boolean {
  if (context === null || description === null) return false;
  const c = context.toLowerCase();
  const d = description.toLowerCase();
  return (
    c === "coderabbit" &&
    (d.includes("rate limited") || d.includes("rate limit"))
  );
}

/**
 * True when a completed CodeRabbit GitHub check run reports a rate-limit or
 * file-count plan block instead of a completed review.
 */
export function isCoderabbitBlockedCheckRun(input: {
  readonly name: string | null | undefined;
  readonly status: string | null | undefined;
  readonly title: string | null | undefined;
  readonly summary: string | null | undefined;
}): boolean {
  if (
    input.name?.toLowerCase() !== "coderabbit" ||
    input.status?.toLowerCase() !== "completed"
  ) {
    return false;
  }
  const title = (input.title ?? "").toLowerCase();
  if (title.includes("review completed")) return false;
  const combined = `${title}\n${(input.summary ?? "").toLowerCase()}`;
  return (
    combined.includes("review rate limited") ||
    combined.includes("rate limited by coderabbit.ai") ||
    combined.includes("review limit reached") ||
    combined.includes("review skipped: too many files") ||
    (combined.includes("action not completed") &&
      (combined.includes("rate limit") ||
        combined.includes("too many files") ||
        combined.includes("exceed the limit"))) ||
    (combined.includes("review skipped") &&
      combined.includes("exceed the limit"))
  );
}

export const coderabbitProvider: ReviewProvider = {
  id: "coderabbit",
  displayName: "CodeRabbit",
  startsReviewOnPush: true,
  // A renovate bot PR (#918) carries a CodeRabbit review, so bot-authored
  // pull requests are reviewable with no allowlist to maintain.
  botAuthoredPullRequestPolicy: "review",
  authorLogins: [CODERABBIT_LOGIN],
  parseSeverity: parseCoderabbitSeverity,
  parseFindingTitle: parseCoderabbitFindingTitle,
  findingKey: coderabbitFindingKey,
  parseReviewBodyFindings: parseCoderabbitReviewBodies,
  completion: {
    kind: "review-at-head",
    cleanSignal: {
      marker: COVERAGE_MARKER,
      parseReviewedHead: parseCoderabbitCleanHead,
    },
  },
  detectSkip: null,
  // Hitting the plan's review or credit limit posts an issue comment instead
  // of a review (PRs #915/#921), so without this the gate polls to its
  // deadline on a head that will never be reviewed. The notice names both the
  // hourly refill and the exhausted organisation credits; either one means no
  // review happened for this head. CodeRabbit also reports exact-head rate
  // limits through GitHub commit status (description="Review rate limited").
  detectBlocked: [
    {
      matches: ["rate limited by coderabbit.ai", "Review limit reached"],
      reason: "usage-limited",
      remediation:
        "Wait for CodeRabbit review capacity to refill or add usage credits, then comment `@coderabbitai review`",
    },
    {
      matches: [
        "<summary>Action not completed</summary>",
        "Review rate limited",
      ],
      reason: "usage-limited",
      remediation:
        "Wait for CodeRabbit review capacity to refill, then comment `@coderabbitai review`",
    },
    {
      matches: [
        "<summary>Action not completed</summary>",
        "Review skipped:",
        "exceed the limit",
      ],
      reason: "usage-limited",
      remediation:
        "Reduce changed files under CodeRabbit's plan limit or exclude generated paths in `.coderabbit.yaml`, then comment `@coderabbitai review`",
    },
    {
      matches: ["Review skipped: Too many files"],
      reason: "usage-limited",
      remediation:
        "Reduce changed files under CodeRabbit's plan limit or exclude generated paths in `.coderabbit.yaml`, then comment `@coderabbitai review`",
    },
    {
      matches: [
        "This PR was authored by a bot without an assigned CodeRabbit review seat.",
      ],
      reason: "missing-seat",
      remediation:
        "Assign the bot a CodeRabbit review seat, then comment `@coderabbitai review`",
    },
  ],
  // Observed working on PR #924: a human `@coderabbitai review` comment draws
  // a "Review triggered" reply even when automatic reviews are paused.
  requestReview: { command: "@coderabbitai review" },
};
