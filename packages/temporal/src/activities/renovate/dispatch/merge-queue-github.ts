import { MERGE_RELEASE } from "@shepherdjerred/ops-model/merge-release.ts";
import type { Octokit } from "octokit";

/** Reads and writes that a bundle PR needs only while it is in the merge queue. */
export function mergeQueueGitHub(
  client: Octokit,
  repo: { owner: string; repo: string },
) {
  return {
    /**
     * Whether `headSha` is the merge App's own merge of main into
     * `previousSha`. GitHub signs that commit, so a push cannot imitate it.
     */
    async isMergeQueueUpdate(
      previousSha: string,
      headSha: string,
    ): Promise<boolean> {
      const { data } = await client.rest.repos.getCommit({
        ...repo,
        ref: headSha,
        per_page: 1,
      });
      const [first, second, ...others] = data.parents;
      if (
        second === undefined ||
        MERGE_RELEASE.stage === "prepared" ||
        data.author?.login !== MERGE_RELEASE.appLogin ||
        data.commit.verification?.verified !== true ||
        first?.sha !== previousSha ||
        others.length > 0
      )
        return false;
      // Page 2 omits the changed files, which only page 1 carries.
      const compared = await client.rest.repos.compareCommitsWithBasehead({
        ...repo,
        basehead: `${second.sha}...main`,
        per_page: 1,
        page: 2,
      });
      return ["ahead", "identical"].includes(compared.data.status);
    },
    /** Close a conflicted PR, unless its head or its conflict changed. */
    async closeConflictedPullRequest(
      number: number,
      headSha: string,
    ): Promise<boolean> {
      const pull = { ...repo, pull_number: number };
      const { data } = await client.rest.pulls.get(pull);
      if (
        data.state !== "open" ||
        data.head.sha !== headSha ||
        data.mergeable !== false
      )
        return false;
      const { data: closed } = await client.rest.pulls.update({
        ...pull,
        state: "closed",
      });
      if (closed.head.sha !== headSha) {
        await client.rest.pulls.update({ ...pull, state: "open" });
        return false;
      }
      await client.rest.issues.createComment({
        ...repo,
        issue_number: number,
        body: "This PR conflicts with main, so it was closed. Its updates are back in the Renovate queue and will be prepared again on current main.",
      });
      return true;
    },
  };
}
