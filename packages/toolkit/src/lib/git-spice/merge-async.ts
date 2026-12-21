import type {
  MergeMember,
  MergeOutcome,
} from "@shepherdjerred/ops-model/merge.ts";
import { z } from "zod";
import { pullPath, type GitHubRead } from "./merge-stack.ts";

const requestId = z.uuid();
const pending = z.object({
  status: z.literal("pending"),
  details: z.object({
    uuid: requestId,
    merge_method: z.literal("squash"),
    merge_action: z.literal("direct_merge"),
    expected_head_sha: z.string(),
    bypass_rules: z.literal(true).optional(),
  }),
});
const complete = z.object({
  status: z.literal("merged"),
  details: z.object({ sha: z.string().regex(/^[a-f0-9]{40}$/u) }),
});
const failed = z.object({
  status: z.literal("failed"),
  details: z.object({ message: z.string() }),
});
export type PutMerge = (path: string, body: string) => Promise<Response>;

/** Only an already verified native stack (or a standalone PR) is admissible.
 * Exactly one native operation. No git push, sequential fallback, or write retry. */
export async function submitNativeMerge(
  top: MergeMember,
  put: PutMerge,
  confirm: (sha: string) => Promise<MergeOutcome>,
): Promise<MergeOutcome> {
  const uncertain: MergeOutcome = {
    kind: "unknown",
    reason: "Unconfirmed GitHub dispatch. Reconciling read-only.",
  };
  try {
    const response = await put(
      `${pullPath(top.pr)}/merge-async`,
      JSON.stringify({
        sha: top.headSha,
        merge_method: "squash",
        merge_action: "direct_merge",
        // Required so GitHub applies the App's explicit PR-only bypass on the
        // separate merge-writer ruleset (type: "update"). The main ruleset
        // does not list this App as a bypass actor, so required checks and
        // squash-only PR rules remain enforced by GitHub.
        bypass_rules: true,
      }),
    );
    // Only explicit rejections of this PUT prove no work was accepted.
    // A conflict may identify an in-flight request. A missing GET receipt
    // can be expired and never proves that a write was rejected.
    if ([400, 403, 404, 422].includes(response.status))
      return {
        kind: "needs-action",
        reason: `GitHub declined the merge request (HTTP ${String(response.status)}). Check App access, PR state and merge eligibility before retrying.`,
      };
    if (response.status === 200) {
      const done = complete.safeParse(await response.json());
      if (!done.success) return uncertain;
      return await confirm(done.data.details.sha);
    }
    if (response.status !== 202 && response.status !== 409) return uncertain;
    const receipt = pending.safeParse(await response.json());
    if (
      !receipt.success ||
      receipt.data.details.expected_head_sha !== top.headSha
    )
      return uncertain;
    return { kind: "submitted", githubRequestId: receipt.data.details.uuid };
  } catch {
    // A broken connection or an unreadable receipt cannot prove rejection.
    return uncertain;
  }
}

/** A failed result is conclusive only at a previously acknowledged request's URL. */
export async function nativeMergeResult(
  top: MergeMember,
  id: string,
  read: GitHubRead,
): Promise<
  z.infer<typeof complete> | { status: "failed" | "unknown" | "pending" }
> {
  const path = `${pullPath(top.pr)}/merge-async/${requestId.parse(id)}`;
  const result = await read(path);
  const receipt = pending.safeParse(result);
  if (
    receipt.success &&
    receipt.data.details.uuid === id &&
    receipt.data.details.expected_head_sha === top.headSha
  )
    return { status: "pending" };
  const success = complete.safeParse(result);
  if (success.success) return success.data;
  if (failed.safeParse(result).success) return { status: "failed" };
  return { status: "unknown" };
}
