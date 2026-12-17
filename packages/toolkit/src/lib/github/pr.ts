import { runGhCommand } from "./client.ts";
import { PullRequestSchema, ReviewsResponseSchema } from "./schemas.ts";
import type { PullRequest, Review } from "./types.ts";

export async function getPullRequest(
  prNumber: number | string,
  repo?: string,
): Promise<PullRequest | null> {
  const result = await runGhCommand(
    [
      "pr",
      "view",
      String(prNumber),
      "--json",
      "number,title,url,headRefName,headRefOid,baseRefName,state,isDraft,mergeable,reviewDecision",
    ],
    PullRequestSchema,
    repo,
  );

  if (!result.success) {
    // Surface the gh error so callers don't mistranslate "no git remote" as
    // "PR does not exist". Write to stderr so command output (JSON or report)
    // still parses cleanly on stdout.
    if (result.error !== undefined && result.error.length > 0) {
      console.error(`gh error: ${result.error}`);
    }
    return null;
  }

  return result.data ?? null;
}

export async function getPullRequestForBranch(
  repo?: string,
): Promise<PullRequest | null> {
  const branchResult = Bun.spawnSync(["git", "branch", "--show-current"], {
    windowsHide: true,
  });
  const branch =
    branchResult.exitCode === 0 ? branchResult.stdout.toString().trim() : "";
  const args = ["pr", "view"];
  if (branch.length > 0) args.push(branch);
  args.push(
    "--json",
    "number,title,url,headRefName,headRefOid,baseRefName,state,isDraft,mergeable,reviewDecision",
  );
  const result = await runGhCommand(args, PullRequestSchema, repo);

  if (!result.success) {
    if (result.error !== undefined && result.error.length > 0) {
      console.error(`gh error: ${result.error}`);
    }
    return null;
  }

  return result.data ?? null;
}

export async function getReviews(
  prNumber: number | string,
  repo?: string,
): Promise<Review[]> {
  const result = await runGhCommand(
    ["pr", "view", String(prNumber), "--json", "reviews"],
    ReviewsResponseSchema,
    repo,
  );

  if (!result.success) {
    throw new Error(result.error ?? "gh pr view reviews failed");
  }
  return result.data?.reviews ?? [];
}

export async function getLatestReviewsByAuthor(
  prNumber: number | string,
  repo?: string,
): Promise<Map<string, Review>> {
  const reviews = await getReviews(prNumber, repo);
  const latestByAuthor = new Map<string, Review>();

  // Sort by date and keep latest per author
  const sortedReviews = reviews.toSorted(
    (a, b) =>
      (b.submittedAt === null ? 0 : new Date(b.submittedAt).getTime()) -
      (a.submittedAt === null ? 0 : new Date(a.submittedAt).getTime()),
  );

  for (const review of sortedReviews) {
    if (!latestByAuthor.has(review.author.login)) {
      latestByAuthor.set(review.author.login, review);
    }
  }

  return latestByAuthor;
}
