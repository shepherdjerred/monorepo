import { z } from "zod";

export type GitHubRepository = {
  readonly owner: string;
  readonly repo: string;
};

export type FetchLike = (
  input: string,
  init?: RequestInit,
) => Promise<Response>;

const PENDING_RELEASE_LABEL = "autorelease: pending";
const CLOSED_PR_PAGE_SIZE = 100;
// Matches release-please's own Manifest.findMergedReleasePullRequests() scan
// bound (`pullRequestIterator(targetBranch, "MERGED", 200, false)`), which
// counts merged PRs (`merged_at` present) rather than unmerged closed PRs
// while reading GitHub's primary pulls store instead of the Search API.
const MERGED_PR_SCAN_LIMIT = 200;

const BranchRefSchema = z.object({
  object: z.object({ sha: z.string() }),
});

const ClosedPullRequestSchema = z.object({
  merged_at: z.string().nullable(),
  labels: z.array(z.object({ name: z.string() })),
});

type ClosedPullRequestInspection = {
  readonly merged: boolean;
  readonly pendingRelease: boolean;
};

function githubHeaders(token: string): Record<string, string> {
  return {
    Accept: "application/vnd.github+json",
    Authorization: `Bearer ${token}`,
    "X-GitHub-Api-Version": "2022-11-28",
  };
}

export async function branchSha(
  repository: GitHubRepository,
  token: string,
  branch: string,
): Promise<string> {
  const response = await fetch(
    `https://api.github.com/repos/${repository.owner}/${repository.repo}/git/ref/heads/${encodeURIComponent(branch)}`,
    { headers: githubHeaders(token), signal: AbortSignal.timeout(30_000) },
  );
  if (!response.ok) {
    throw new Error(
      `Could not resolve ${branch} on GitHub (${String(response.status)} ${response.statusText})`,
    );
  }
  const ref = BranchRefSchema.safeParse(await response.json());
  if (!ref.success) {
    throw new Error(`GitHub returned no commit SHA for ${branch}`);
  }
  return ref.data.object.sha;
}

function inspectClosedPullRequest(item: unknown): ClosedPullRequestInspection {
  const pullRequest = ClosedPullRequestSchema.safeParse(item);
  if (!pullRequest.success) {
    throw new Error(
      "GitHub returned an invalid pull request entry when checking release pull requests",
    );
  }
  const merged =
    pullRequest.data.merged_at !== null && pullRequest.data.merged_at !== "";
  const hasPendingLabel = pullRequest.data.labels.some(
    (label) => label.name === PENDING_RELEASE_LABEL,
  );
  return { merged, pendingRelease: merged && hasPendingLabel };
}

function hasMoreClosedPullRequestPages(
  response: Response,
  pageLength: number,
): boolean {
  if (pageLength === 0) {
    return false;
  }
  const linkHeader = response.headers.get("link");
  if (linkHeader !== null) {
    return /<[^<>]+>;\s*rel="next"/i.test(linkHeader);
  }
  return pageLength >= CLOSED_PR_PAGE_SIZE;
}

type ClosedPullRequestQuery = {
  readonly fetcher: FetchLike;
  readonly repository: GitHubRepository;
  readonly token: string;
  readonly targetBranch: string;
};

async function fetchClosedPullRequestPage(
  query: ClosedPullRequestQuery,
  page: number,
): Promise<{
  readonly response: Response;
  readonly items: readonly unknown[];
}> {
  const { fetcher, repository, token, targetBranch } = query;
  const response = await fetcher(
    `https://api.github.com/repos/${repository.owner}/${repository.repo}/pulls?state=closed&base=${encodeURIComponent(targetBranch)}&sort=updated&direction=desc&per_page=${String(CLOSED_PR_PAGE_SIZE)}&page=${String(page)}`,
    { headers: githubHeaders(token), signal: AbortSignal.timeout(30_000) },
  );
  if (!response.ok) {
    throw new Error(
      `Could not query merged release pull requests on GitHub (${String(response.status)} ${response.statusText})`,
    );
  }
  const items: unknown = await response.json();
  if (!Array.isArray(items)) {
    throw new TypeError(
      "GitHub returned a non-array pulls response for merged release pull requests",
    );
  }
  return { response, items };
}

export async function hasMergedPendingReleasePullRequest(
  repository: GitHubRepository,
  token: string,
  targetBranch: string,
  fetchImpl?: FetchLike,
): Promise<boolean> {
  const query: ClosedPullRequestQuery = {
    fetcher: fetchImpl ?? globalThis.fetch,
    repository,
    token,
    targetBranch,
  };
  let mergedInspected = 0;
  for (let page = 1; mergedInspected < MERGED_PR_SCAN_LIMIT; page += 1) {
    const { response, items } = await fetchClosedPullRequestPage(query, page);
    for (const item of items) {
      const inspection = inspectClosedPullRequest(item);
      if (!inspection.merged) {
        continue;
      }
      if (inspection.pendingRelease) {
        return true;
      }
      mergedInspected += 1;
      if (mergedInspected >= MERGED_PR_SCAN_LIMIT) {
        return false;
      }
    }
    if (!hasMoreClosedPullRequestPages(response, items.length)) {
      return false;
    }
  }
  return false;
}
