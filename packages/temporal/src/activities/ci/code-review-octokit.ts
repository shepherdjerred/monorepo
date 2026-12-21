import { Octokit } from "octokit";
import { pullRequestTarget } from "#lib/pull-request-target.ts";
import type {
  CodeReviewCommitStatusState,
  PullRequestMetadata,
} from "./code-review-types.ts";

export function defaultGetReviewToken(): string | undefined {
  return Bun.env["GITHUB_REVIEW_TOKEN"];
}

export async function defaultGetPullRequest(
  token: string,
  params: { owner: string; repo: string; prNumber: number },
): Promise<PullRequestMetadata> {
  const octokit = new Octokit({ auth: token });
  const { data } = await octokit.rest.pulls.get({
    owner: params.owner,
    repo: params.repo,
    pull_number: params.prNumber,
  });
  return {
    state: data.state === "open" ? "open" : "closed",
    draft: data.draft === true,
    baseRef: pullRequestTarget(data),
    headSha: data.head.sha,
    author: {
      login: data.user.login,
      type: data.user.type,
    },
  };
}

export async function defaultCreateCommitStatus(
  token: string,
  params: {
    owner: string;
    repo: string;
    sha: string;
    context: string;
    state: CodeReviewCommitStatusState;
    description: string;
    targetUrl?: string | undefined;
  },
): Promise<void> {
  const octokit = new Octokit({ auth: token });
  await octokit.rest.repos.createCommitStatus({
    owner: params.owner,
    repo: params.repo,
    sha: params.sha,
    context: params.context,
    state: params.state,
    description: params.description,
    ...(params.targetUrl === undefined ? {} : { target_url: params.targetUrl }),
  });
}
