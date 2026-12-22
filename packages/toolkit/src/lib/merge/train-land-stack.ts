import type { MergeTrainMember } from "@shepherdjerred/ops-model/merge-train.ts";
import { nativeMergeResult } from "#lib/git-spice/merge-async.ts";
import type { GitHubRead } from "#lib/git-spice/merge-stack.ts";

export type SingleEntryOutcome =
  | {
      kind: "landed";
      commits: string[];
      tipSha: string;
      githubRequestId: string | null;
    }
  | { kind: "needs_action"; reason: string; githubRequestId: string | null }
  | { kind: "unknown"; reason: string; githubRequestId: string | null };

export async function awaitNativeMerge(
  top: MergeTrainMember["members"][number],
  requestId: string,
  read: GitHubRead,
  sleep: (ms: number) => Promise<void>,
): Promise<
  | { status: "merged"; sha: string }
  | { status: "failed"; message: string }
  | { status: "unknown" }
> {
  for (let poll = 0; poll < 25; poll += 1) {
    const receipt = await nativeMergeResult(top, requestId, read);
    if (receipt.status === "merged") {
      return { status: "merged", sha: receipt.details.sha };
    }
    if (receipt.status === "failed") {
      return { status: "failed", message: receipt.message };
    }
    if (receipt.status === "unknown") return { status: "unknown" };
    await sleep(2000);
  }
  return { status: "unknown" };
}
