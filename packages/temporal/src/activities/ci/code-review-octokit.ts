import { setTimeout as pause } from "node:timers/promises";
import { Octokit } from "octokit";
import { pullRequestTarget } from "#lib/pull-request-target.ts";
import type {
  CodeReviewCommitStatusState,
  PullRequestMetadata,
} from "./code-review-types.ts";

const STACK_REGISTRATION_RETRY_DELAYS_MS = [1500, 2500] as const;

export function defaultGetReviewToken(): string | undefined {
  return Bun.env["GITHUB_REVIEW_TOKEN"];
}

export async function defaultGetPullRequest(
  token: string,
  params: { owner: string; repo: string; prNumber: number },
): Promise<PullRequestMetadata> {
  const octokit = new Octokit({ auth: token });
  const fetchPr = () =>
    octokit.rest.pulls.get({
      owner: params.owner,
      repo: params.repo,
      pull_number: params.prNumber,
      headers: { "X-GitHub-Api-Version": "2026-03-10" },
    });
  let { data } = await fetchPr();
  let baseRef = pullRequestTarget(data);
  if (baseRef !== "main" && data.state === "open" && data.draft !== true) {
    // git-spice pushes branch refs 1-2s before GitHub registers pull.stack (AI-2013).
    for (const delayMs of STACK_REGISTRATION_RETRY_DELAYS_MS) {
      await pause(delayMs);
      ({ data } = await fetchPr());
      baseRef = pullRequestTarget(data);
      if (baseRef === "main") break;
    }
  }
  return {
    state: data.state === "open" ? "open" : "closed",
    draft: data.draft === true,
    baseRef,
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
