import { z } from "zod";
import { UpstreamError } from "@shepherdjerred/ops-clients/http.ts";

export const PageInfoSchema = z.object({
  hasNextPage: z.boolean(),
  endCursor: z.string().nullable(),
});

export const ActorSchema = z
  .object({ login: z.string(), __typename: z.string() })
  .nullable();

export const RollupStateSchema = z.enum([
  "SUCCESS",
  "FAILURE",
  "ERROR",
  "PENDING",
  "EXPECTED",
]);

export const ReviewNodeSchema = z.object({
  state: z.string(),
  author: z.object({ login: z.string() }).nullable(),
  commit: z.object({ oid: z.string() }).nullable(),
});

export const OpenPullRequestSchema = z.object({
  number: z.number().int(),
  title: z.string(),
  url: z.url(),
  author: ActorSchema,
  isDraft: z.boolean(),
  createdAt: z.string(),
  updatedAt: z.string(),
  reviewDecision: z
    .enum(["APPROVED", "CHANGES_REQUESTED", "REVIEW_REQUIRED"])
    .nullable(),
  mergeable: z.enum(["MERGEABLE", "CONFLICTING", "UNKNOWN"]),
  headRefName: z.string(),
  baseRefName: z.string().default("main"),
  labels: z.object({ nodes: z.array(z.object({ name: z.string() })) }),
  commits: z.object({
    nodes: z.array(
      z.object({
        commit: z.object({
          oid: z.string(),
          statusCheckRollup: z.object({ state: RollupStateSchema }).nullable(),
        }),
      }),
    ),
  }),
  reviews: z
    .object({ nodes: z.array(ReviewNodeSchema.nullable()) })
    .default({ nodes: [] }),
});

export const MergedPullRequestSchema = z.object({
  number: z.number().int(),
  title: z.string(),
  url: z.url(),
  headRefName: z.string().optional(),
  author: ActorSchema,
  createdAt: z.string(),
  updatedAt: z.string(),
  mergedAt: z.string().nullable(),
});

export const CommitSchema = z.object({
  oid: z.string(),
  messageHeadline: z.string(),
  committedDate: z.string(),
  url: z.url(),
});

export const GraphqlRateLimitSchema = z.object({
  rateLimit: z.object({
    limit: z.number().int().nonnegative(),
    cost: z.number().int().nonnegative(),
    remaining: z.number().int().nonnegative(),
    resetAt: z.string(),
    used: z.number().int().nonnegative(),
  }),
});

export const RestRateLimitSchema = z.object({
  resources: z.object({
    core: z.object({
      limit: z.number().int().nonnegative(),
      remaining: z.number().int().nonnegative(),
      used: z.number().int().nonnegative(),
      reset: z.number().int().nonnegative(),
    }),
  }),
});

export const PullRequestBodySchema = z.object({
  repository: z.object({
    pullRequest: z
      .object({
        number: z.number().int(),
        title: z.string(),
        body: z.string(),
        headRefName: z.string(),
        url: z.url(),
      })
      .nullable(),
  }),
});

export const RestReleaseSchema = z.object({
  tag_name: z.string(),
  name: z.string().nullable(),
  body: z.string().nullable().optional(),
  html_url: z.url(),
  draft: z.boolean(),
  prerelease: z.boolean(),
  published_at: z.string().nullable(),
  created_at: z.string(),
});

type GitHubReleaseNote = {
  tagName: string;
  name: string;
  body: string;
  url: string;
  prerelease: boolean;
  publishedAt: string | null;
};

export function toGitHubReleaseNote(
  release: z.infer<typeof RestReleaseSchema>,
): GitHubReleaseNote {
  return {
    tagName: release.tag_name,
    name: release.name ?? release.tag_name,
    body: release.body ?? "",
    url: release.html_url,
    prerelease: release.prerelease,
    publishedAt: release.published_at ?? release.created_at,
  };
}

export const RestCompareSchema = z.object({
  ahead_by: z.number().int().nonnegative(),
  html_url: z.url(),
  commits: z.array(
    z.object({
      sha: z.string(),
      commit: z.object({
        message: z.string(),
        committer: z
          .object({ date: z.string().optional() })
          .nullable()
          .optional(),
        author: z.object({ date: z.string().optional() }).nullable().optional(),
      }),
    }),
  ),
});

export const RestGitRefSchema = z.object({
  ref: z.string(),
  object: z.object({ sha: z.string(), type: z.string() }),
});

export const RestRepoMetaSchema = z.object({
  full_name: z.string(),
  default_branch: z.string(),
  html_url: z.url(),
  homepage: z.string().nullable().optional(),
});

export function toOpenPullRequest(pr: z.infer<typeof OpenPullRequestSchema>) {
  const headCommit = pr.commits.nodes[0]?.commit;
  const headOid = headCommit?.oid;
  const checks: z.infer<typeof RollupStateSchema> | "NONE" =
    headCommit?.statusCheckRollup?.state ?? "NONE";
  return {
    number: pr.number,
    title: pr.title,
    url: pr.url,
    author: toAuthor(pr.author),
    draft: pr.isDraft,
    createdAt: pr.createdAt,
    updatedAt: pr.updatedAt,
    reviewDecision: pr.reviewDecision,
    mergeable: pr.mergeable,
    branch: pr.headRefName,
    baseRefName: pr.baseRefName,
    headOid,
    exactHeadApproved: isExactHeadApproved(headOid, pr.reviews.nodes),
    labels: pr.labels.nodes.map((label) => label.name),
    checks,
  };
}

export function toMergedPullRequest(
  pr: z.infer<typeof MergedPullRequestSchema>,
  mergedAt: string,
): {
  number: number;
  title: string;
  url: string;
  branch?: string;
  author: ReturnType<typeof toAuthor>;
  createdAt: string;
  mergedAt: string;
} {
  return {
    number: pr.number,
    title: pr.title,
    url: pr.url,
    ...(pr.headRefName === undefined ? {} : { branch: pr.headRefName }),
    author: toAuthor(pr.author),
    createdAt: pr.createdAt,
    mergedAt,
  };
}

export function toCommitComparison(data: z.infer<typeof RestCompareSchema>) {
  return {
    aheadBy: data.ahead_by,
    htmlUrl: data.html_url,
    commits: data.commits.map((entry) => ({
      sha: entry.sha,
      headline: (entry.commit.message.split("\n")[0] ?? "").trim(),
      committedAt:
        entry.commit.committer?.date ?? entry.commit.author?.date ?? "",
    })),
  };
}

export function toGitHubRepoInfo(meta: z.infer<typeof RestRepoMetaSchema>): {
  owner: string;
  name: string;
  defaultBranch: string;
  htmlUrl: string;
  homepage: string | null;
} {
  const parts = meta.full_name.split("/");
  const [owner, name] = parts;
  if (
    parts.length !== 2 ||
    owner === undefined ||
    owner === "" ||
    name === undefined ||
    name === ""
  ) {
    throw new UpstreamError("github", "repository full_name is invalid");
  }
  return {
    owner,
    name,
    defaultBranch: meta.default_branch,
    htmlUrl: meta.html_url,
    homepage: meta.homepage ?? null,
  };
}

const EXACT_APPROVER_LOGIN = "shepherdjerred";

export function toAuthor(
  actor: z.infer<typeof ActorSchema>,
): { login: string; kind: "user" | "bot" } | undefined {
  return actor === null
    ? undefined
    : {
        login: actor.login,
        kind: actor.__typename === "Bot" ? "bot" : "user",
      };
}

export function isExactHeadApproved(
  headOid: string | undefined,
  reviews: readonly (z.infer<typeof ReviewNodeSchema> | null)[],
): boolean {
  if (headOid === undefined) {
    return false;
  }
  let approvedOnHead = false;
  for (const review of reviews) {
    if (review?.author?.login !== EXACT_APPROVER_LOGIN) {
      continue;
    }
    if (review.state === "APPROVED") {
      approvedOnHead = review.commit?.oid === headOid;
    } else if (
      review.state === "CHANGES_REQUESTED" ||
      review.state === "DISMISSED"
    ) {
      approvedOnHead = false;
    }
  }
  return approvedOnHead;
}

export function connection<T extends z.ZodType>(item: T) {
  return z.object({ pageInfo: PageInfoSchema, nodes: z.array(item) });
}

export const OpenPullRequestsResponseSchema = z.object({
  repository: z.object({ pullRequests: connection(OpenPullRequestSchema) }),
});

export const MergedPullRequestsResponseSchema = z.object({
  repository: z.object({ pullRequests: connection(MergedPullRequestSchema) }),
});

export const PathHistoryResponseSchema = z.object({
  repository: z.object({
    ref: z
      .object({ target: z.object({ history: connection(CommitSchema) }) })
      .nullable(),
  }),
});

export const BranchHeadResponseSchema = z.object({
  repository: z.object({
    ref: z
      .object({
        target: CommitSchema.extend({
          statusCheckRollup: z.object({ state: RollupStateSchema }).nullable(),
        }),
      })
      .nullable(),
  }),
});

export const IssueSearchResponseSchema = z.object({
  search: z.object({
    nodes: z.array(
      z.object({
        number: z.number().int(),
        title: z.string(),
        url: z.url(),
        body: z.string(),
      }),
    ),
  }),
});

export function toCommit(commit: z.infer<typeof CommitSchema>) {
  return {
    oid: commit.oid,
    headline: commit.messageHeadline,
    committedAt: commit.committedDate,
    url: commit.url,
  };
}

export function toBranchHead(
  data: z.infer<typeof BranchHeadResponseSchema>,
  branch: string,
) {
  const target = data.repository.ref?.target;
  if (target === undefined) {
    throw new Error(`GitHub branch ${branch} does not exist`);
  }
  const checks: z.infer<typeof RollupStateSchema> | "NONE" =
    target.statusCheckRollup?.state ?? "NONE";
  return { ...toCommit(target), checks };
}

export function toOpenIssue(
  data: z.infer<typeof IssueSearchResponseSchema>,
  title: string,
) {
  const matches = data.search.nodes.filter((issue) => issue.title === title);
  const [issue] = matches;
  if (issue === undefined || matches.length > 1) {
    throw new Error(
      `Expected one open issue titled "${title}", found ${String(matches.length)}`,
    );
  }
  return { number: issue.number, url: issue.url, body: issue.body };
}

export function toRateLimits(
  graphqlData: z.infer<typeof GraphqlRateLimitSchema>,
  restData: z.infer<typeof RestRateLimitSchema>,
) {
  const gql = graphqlData.rateLimit;
  const core = restData.resources.core;
  return {
    graphql: {
      limit: gql.limit,
      remaining: gql.remaining,
      used: gql.used,
      resetAt: gql.resetAt,
      cost: gql.cost,
    },
    core: {
      limit: core.limit,
      remaining: core.remaining,
      used: core.used,
      resetAt: new Date(core.reset * 1000).toISOString(),
    },
  };
}

export function toPullRequestBody(
  data: z.infer<typeof PullRequestBodySchema>,
  number: number,
) {
  const pr = data.repository.pullRequest;
  if (pr === null) {
    throw new UpstreamError("github", `PR #${String(number)} not found`, 404);
  }
  return {
    number: pr.number,
    title: pr.title,
    body: pr.body,
    headRefName: pr.headRefName,
    url: pr.url,
  };
}

export const OPEN_PULL_REQUESTS = `
query OpenPullRequests($owner: String!, $name: String!, $after: String) {
  repository(owner: $owner, name: $name) {
    pullRequests(states: OPEN, first: 50, after: $after, orderBy: {field: CREATED_AT, direction: DESC}) {
      pageInfo { hasNextPage endCursor }
      nodes {
        number title url isDraft createdAt updatedAt reviewDecision mergeable headRefName baseRefName
        author { login __typename }
        labels(first: 20) { nodes { name } }
        commits(last: 1) { nodes { commit { oid statusCheckRollup { state } } } }
        reviews(last: 20) { nodes { state author { login } commit { oid } } }
      }
    }
  }
}`;

export const MERGED_PULL_REQUESTS = `
query MergedPullRequests($owner: String!, $name: String!, $after: String) {
  repository(owner: $owner, name: $name) {
    pullRequests(states: MERGED, first: 100, after: $after, orderBy: {field: UPDATED_AT, direction: DESC}) {
      pageInfo { hasNextPage endCursor }
      nodes { number title url headRefName createdAt updatedAt mergedAt author { login __typename } }
    }
  }
}`;

export const PATH_HISTORY = `
query PathHistory($owner: String!, $name: String!, $ref: String!, $path: String!, $since: GitTimestamp!, $after: String) {
  repository(owner: $owner, name: $name) {
    ref(qualifiedName: $ref) {
      target {
        ... on Commit {
          history(path: $path, since: $since, first: 100, after: $after) {
            pageInfo { hasNextPage endCursor }
            nodes { oid messageHeadline committedDate url }
          }
        }
      }
    }
  }
}`;

export const BRANCH_HEAD = `
query BranchHead($owner: String!, $name: String!, $ref: String!) {
  repository(owner: $owner, name: $name) {
    ref(qualifiedName: $ref) {
      target {
        ... on Commit { oid messageHeadline committedDate url statusCheckRollup { state } }
      }
    }
  }
}`;

export const ISSUE_SEARCH = `
query IssueSearch($query: String!) {
  search(query: $query, type: ISSUE, first: 5) {
    nodes { ... on Issue { number title url body } }
  }
}`;

export const PULL_REQUEST_BODY = `
query PullRequestBody($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) {
      number title body headRefName url
    }
  }
}`;

export const GRAPHQL_RATE_LIMIT = `
query RateLimit {
  rateLimit { limit cost remaining resetAt used }
}`;
