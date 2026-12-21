import { Octokit } from "octokit";

const STATUSES_PAGE_SIZE = 100;

export type ConflictCheckPullRef = {
  number: number;
  head: { sha: string; ref: string };
  base: { ref: string };
};

export type CommitStatusState = "success" | "failure" | "pending" | "error";

export type CommitStatusRef = {
  owner: string;
  repo: string;
  sha: string;
  context: string;
};

export type CommitStatus = {
  state: string;
  description: string | null;
  target_url: string | null;
};

export type CommitStatusWrite = CommitStatusRef & {
  state: CommitStatusState;
  description: string;
  target_url?: string;
};

/**
 * Minimal client surface the activity needs. Production wraps `new Octokit()`,
 * tests inject a stub — neither has to grapple with Octokit's full type tree.
 */
export type ConflictCheckClient = {
  listOpenPrs: (params: {
    owner: string;
    repo: string;
  }) => Promise<ConflictCheckPullRef[]>;
  getPr?: (params: {
    owner: string;
    repo: string;
    prNumber: number;
  }) => Promise<ConflictCheckPullRef>;
  readCommitStatus: (ref: CommitStatusRef) => Promise<CommitStatus | null>;
  createCommitStatus: (params: CommitStatusWrite) => Promise<void>;
};

export function defaultCreateClient(token: string): ConflictCheckClient {
  const octokit = new Octokit({ auth: token });
  return {
    async listOpenPrs(params) {
      const data = await octokit.paginate(octokit.rest.pulls.list, {
        owner: params.owner,
        repo: params.repo,
        state: "open",
        per_page: 100,
        headers: { "X-GitHub-Api-Version": "2026-03-10" },
      });
      return data;
    },
    async getPr(params) {
      const { data } = await octokit.rest.pulls.get({
        owner: params.owner,
        repo: params.repo,
        pull_number: params.prNumber,
        headers: { "X-GitHub-Api-Version": "2026-03-10" },
      });
      return data;
    },
    async readCommitStatus({ owner, repo, sha, context }) {
      for (let page = 1; ; page += 1) {
        const { data } = await octokit.rest.repos.getCombinedStatusForRef({
          owner,
          repo,
          ref: sha,
          per_page: STATUSES_PAGE_SIZE,
          page,
        });
        const status = data.statuses.find(
          (entry) => entry.context.toLowerCase() === context,
        );
        if (status !== undefined) return status;
        if (page * STATUSES_PAGE_SIZE >= data.total_count) return null;
      }
    },
    async createCommitStatus(params) {
      await octokit.rest.repos.createCommitStatus({
        owner: params.owner,
        repo: params.repo,
        sha: params.sha,
        context: params.context,
        state: params.state,
        description: params.description,
        ...(params.target_url === undefined
          ? {}
          : { target_url: params.target_url }),
      });
    },
  };
}
