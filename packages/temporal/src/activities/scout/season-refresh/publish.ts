import { z } from "zod";
import { RemediationRefusedError } from "#activities/remediation/checkout-changes.ts";
import type { FetchLike } from "#lib/github-app-token.ts";

const API_ROOT = "https://api.github.com";
const TIMEOUT_MS = 30_000;
const AUTHOR = { name: "CI Bot", email: "ci@sjer.red" };
const LOST_NOTES =
  "An earlier attempt of this run pushed the branch but did not open its PR. Its agent notes are lost; see the diff.";

const ShaSchema = z.object({ sha: z.string().regex(/^[0-9a-f]{40}$/u) });
const IdentitySchema = z.object({ email: z.string() });
const CommitSchema = z.object({
  tree: ShaSchema,
  author: IdentitySchema,
  committer: IdentitySchema,
  message: z.string(),
  parents: z.array(ShaSchema),
});
const BranchesSchema = z.array(
  z.object({ ref: z.string(), object: ShaSchema }),
);
const PullRequestSchema = z.object({
  number: z.int().positive(),
  html_url: z.url(),
  head: ShaSchema,
  state: z.enum(["open", "closed"]),
  merged_at: z.string().nullable(),
});
const ChangedFilesSchema = z.array(z.object({ filename: z.string() }));

type SeasonBranch = {
  repoSlug: string;
  /** The same for every attempt of one workflow run. */
  branch: string;
  signal: AbortSignal;
};

type PublishSeasonRefreshInput = SeasonBranch & {
  /** The commit that the new file contents were checked against. */
  baseSha: string;
  title: string;
  body: string;
  files: ReadonlyMap<string, string>;
  ghToken: string;
};

type PublishedSeasonRefresh = {
  commitHash: string;
  prUrl: string;
  changedFiles: string[];
};

/** Its contents can be different from those of this attempt. */
export type EarlierPullRequest = PublishedSeasonRefresh & {
  state: "open" | "closed" | "merged";
};

/** Requests with the token, each of which first checks the signal. */
function githubRequests(
  input: SeasonBranch & { ghToken: string },
  fetchApi: FetchLike,
) {
  return async <T>(
    operation: string,
    path: string,
    schema: z.ZodType<T>,
    body?: unknown,
  ): Promise<T> => {
    input.signal.throwIfAborted();
    const response = await fetchApi(
      `${API_ROOT}/repos/${input.repoSlug}/${path}`,
      {
        method: body === undefined ? "GET" : "POST",
        headers: {
          Accept: "application/vnd.github+json",
          Authorization: `Bearer ${input.ghToken}`,
          "Content-Type": "application/json",
          "User-Agent": "temporal-scout-season-refresh/1",
          "X-GitHub-Api-Version": "2022-11-28",
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        redirect: "error",
        signal: AbortSignal.any([
          input.signal,
          AbortSignal.timeout(TIMEOUT_MS),
        ]),
      },
    );
    if (!response.ok) {
      throw new Error(
        `GitHub refused to ${operation}: HTTP ${String(response.status)}`,
      );
    }
    return schema.parse(await response.json());
  };
}

async function reuse(
  request: ReturnType<typeof githubRequests>,
  pullRequest: z.infer<typeof PullRequestSchema>,
): Promise<EarlierPullRequest> {
  const files = await request(
    "list the files of the PR",
    `pulls/${String(pullRequest.number)}/files?per_page=100`,
    ChangedFilesSchema,
  );
  return {
    commitHash: pullRequest.head.sha,
    prUrl: pullRequest.html_url,
    changedFiles: files.map((file) => file.filename),
    state: pullRequest.merged_at === null ? pullRequest.state : "merged",
  };
}

/** The PR that an earlier attempt of this run opened, whatever became of it. */
export async function findSeasonPullRequest(
  input: SeasonBranch & { ghToken: string },
  fetchApi: FetchLike = fetch,
): Promise<EarlierPullRequest | undefined> {
  const request = githubRequests(input, fetchApi);
  const [owner] = input.repoSlug.split("/", 1);
  // Closed PRs count too: a person who closed one does not want another.
  const [existing] = await request(
    "look for the PR of this run",
    `pulls?state=all&head=${encodeURIComponent(`${String(owner)}:${input.branch}`)}`,
    z.array(PullRequestSchema),
  );
  return existing === undefined ? undefined : reuse(request, existing);
}

/**
 * Commit the files and open a PR through the GitHub API. The token stays in
 * this process: no command, checkout or file receives it.
 *
 * A run has one branch and one PR. An attempt that finds what an earlier one
 * published finishes that and never changes it, because its own proposal can
 * be different and a person can have edited the branch.
 */
export async function publishSeasonRefresh(
  input: PublishSeasonRefreshInput,
  fetchApi: FetchLike = fetch,
): Promise<PublishedSeasonRefresh | EarlierPullRequest> {
  const existing = await findSeasonPullRequest(input, fetchApi);
  if (existing !== undefined) return existing;

  const request = githubRequests(input, fetchApi);
  const openPullRequest = (body: string) =>
    request("open the PR", "pulls", PullRequestSchema, {
      title: input.title,
      body,
      head: input.branch,
      base: "main",
    });

  const ref = `refs/heads/${input.branch}`;
  const branches = await request(
    "look for the branch of this run",
    `git/matching-refs/heads/${input.branch}`,
    BranchesSchema,
  );
  const pushed = branches.find((branch) => branch.ref === ref);
  if (pushed !== undefined) {
    const commit = await request(
      "read the commit of this run",
      `git/commits/${pushed.object.sha}`,
      CommitSchema,
    );
    // An amended or added commit has another author, committer or message.
    if (
      commit.author.email !== AUTHOR.email ||
      commit.committer.email !== AUTHOR.email ||
      commit.message !== input.title ||
      commit.parents.length !== 1
    ) {
      throw new RemediationRefusedError(
        input.branch,
        "this branch has a commit that this job did not make",
      );
    }
    return reuse(request, await openPullRequest(LOST_NOTES));
  }

  const base = await request(
    "read the base commit",
    `git/commits/${input.baseSha}`,
    CommitSchema,
  );
  const tree = await request("create the tree", "git/trees", ShaSchema, {
    base_tree: base.tree.sha,
    tree: [...input.files].map(([path, content]) => ({
      path,
      mode: "100644",
      type: "blob",
      content,
    })),
  });
  const commit = await request("create the commit", "git/commits", ShaSchema, {
    message: input.title,
    tree: tree.sha,
    parents: [input.baseSha],
    author: AUTHOR,
    committer: AUTHOR,
  });
  await request("create the branch", "git/refs", z.unknown(), {
    ref,
    sha: commit.sha,
  });
  const pullRequest = await openPullRequest(input.body);
  return {
    commitHash: commit.sha,
    prUrl: pullRequest.html_url,
    changedFiles: [...input.files.keys()],
  };
}
