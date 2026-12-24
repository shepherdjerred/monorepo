import { MERGE_RELEASE } from "@shepherdjerred/ops-model/merge-release.ts";

export const MAIN_PARENT_SHA = "7".repeat(40);

/** GitHub's commit shape for the merge App's own `update-branch` merge. */
export function mergeAppUpdateCommit(previousHeadSha: string) {
  if (MERGE_RELEASE.stage === "prepared") {
    throw new Error("The merge App is not provisioned");
  }
  return {
    author: { login: MERGE_RELEASE.appLogin },
    commit: { verification: { verified: true } },
    parents: [{ sha: previousHeadSha }, { sha: MAIN_PARENT_SHA }],
  };
}

/** Answers the two reads that accept a legitimate update; null otherwise. */
export function mergeAppUpdateResponse(
  url: string,
  headSha: string,
  previousHeadSha: string,
): Response | null {
  if (url.endsWith(`/commits/${headSha}`)) {
    return Response.json(mergeAppUpdateCommit(previousHeadSha));
  }
  if (url.includes(`/compare/${MAIN_PARENT_SHA}...main`)) {
    return Response.json({ status: "ahead" });
  }
  return null;
}
