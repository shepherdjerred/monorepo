import type { z } from "zod";
import * as schemas from "@shepherdjerred/ops-clients/github-schemas.ts";

// The 30-day Ops window can exceed 2,000 merges. Leave time to report
// incomplete history in the collector’s 60 seconds.
const MAX_MERGED_PR_PAGES = 50;
const MERGED_PR_TIMEOUT_MS = 45_000;
type Page = z.infer<typeof schemas.MergedPullRequestsResponseSchema>;
type MergedPullRequest = ReturnType<typeof schemas.toMergedPullRequest>;

export async function readMergeHistory(
  since: Date,
  readPage: (after: string | null, signal: AbortSignal) => Promise<Page>,
): Promise<MergedPullRequest[]> {
  const signal = AbortSignal.timeout(MERGED_PR_TIMEOUT_MS);
  const sinceMs = since.getTime();
  const results: MergedPullRequest[] = [];
  const cursors = new Set<string>();
  let after: string | null = null;
  for (let page = 0; page < MAX_MERGED_PR_PAGES; page += 1) {
    signal.throwIfAborted();
    const data = await readPage(after, signal);
    const { nodes, pageInfo } = data.repository.pullRequests;
    for (const pr of nodes) {
      if (Date.parse(pr.updatedAt) < sinceMs) {
        return results;
      }
      if (pr.mergedAt !== null && Date.parse(pr.mergedAt) >= sinceMs) {
        results.push(schemas.toMergedPullRequest(pr, pr.mergedAt));
      }
    }
    if (!pageInfo.hasNextPage) {
      return results;
    }
    const cursor = pageInfo.endCursor;
    if (cursor === null || cursor === "" || cursors.has(cursor)) {
      throw new Error("GitHub merged pull request cursor did not advance");
    }
    cursors.add(cursor);
    after = cursor;
  }
  throw new Error(
    `GitHub merged pull requests exceeded ${String(MAX_MERGED_PR_PAGES)} pages`,
  );
}
