import type {
  MergeMember,
  MergeOutcome,
} from "@shepherdjerred/ops-model/merge.ts";
import { z } from "zod";
import { sanitizeText } from "#lib/ci/redaction.ts";
import { pullPath, type GitHubRead } from "./merge-stack.ts";

const requestId = z.uuid();
const errorBody = z.object({
  message: z.string().optional(),
  details: z
    .object({
      message: z.string().optional(),
    })
    .optional(),
  errors: z
    .array(
      z.union([
        z.string(),
        z.object({
          message: z.string().optional(),
          code: z.string().optional(),
        }),
      ]),
    )
    .optional(),
});
const pending = z.object({
  status: z.literal("pending"),
  details: z.object({
    uuid: requestId,
    merge_method: z.literal("squash"),
    merge_action: z.literal("direct_merge"),
    expected_head_sha: z.string(),
    bypass_rules: z.boolean().optional(),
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

function cleanDetail(text: string): string {
  return sanitizeText(text).replaceAll(/\s+/gu, " ").trim().slice(0, 400);
}

function errorItemText(
  item: string | { message?: string | undefined; code?: string | undefined },
): string {
  return typeof item === "string" ? item : (item.message ?? item.code ?? "");
}

function parseJsonDeclineDetail(raw: string): string | null {
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    return null;
  }
  const parsed = errorBody.safeParse(json);
  if (!parsed.success) return null;
  const parts = new Set(
    [
      parsed.data.message,
      parsed.data.details?.message,
      ...(parsed.data.errors ?? []).map((item) => errorItemText(item)),
    ].flatMap((text) => (text === undefined || text === "" ? [] : [text])),
  );
  return parts.size > 0 ? cleanDetail([...parts].join("; ")) : null;
}

async function readDeclineDetail(response: Response): Promise<string | null> {
  let raw: string;
  try {
    raw = await response.text();
  } catch {
    return null;
  }
  const trimmed = raw.trim();
  if (trimmed === "") return null;
  return parseJsonDeclineDetail(trimmed) ?? cleanDetail(trimmed);
}

/** Only an already verified native stack (or a standalone PR) is admissible.
 * Exactly one native operation. No git push, sequential fallback, or write retry. */
export async function submitNativeMerge(
  top: MergeMember,
  put: PutMerge,
  confirm: (sha: string) => Promise<MergeOutcome>,
  options?: { readonly bypassRules?: boolean },
): Promise<MergeOutcome> {
  const uncertain: MergeOutcome = {
    kind: "unknown",
    reason: "Unconfirmed GitHub dispatch. Reconciling read-only.",
  };
  // GitHub's stacked-PR merge-async API rejects rule bypasses (`bypass_rules:
  // true`), so multi-PR stacks omit `bypass_rules` and rely on the Merge App's
  // `exempt` mode on `merge-writer` (while `main` keeps zero App bypass).
  const includeBypass = options?.bypassRules ?? true;
  try {
    const response = await put(
      `${pullPath(top.pr)}/merge-async`,
      JSON.stringify({
        sha: top.headSha,
        merge_method: "squash",
        merge_action: "direct_merge",
        ...(includeBypass ? { bypass_rules: true } : {}),
      }),
    );
    // Only explicit rejections of this PUT prove no work was accepted.
    // A conflict may identify an in-flight request. A missing GET receipt
    // can be expired and never proves that a write was rejected.
    if ([400, 403, 404, 422].includes(response.status)) {
      const detail = await readDeclineDetail(response);
      return {
        kind: "needs-action",
        reason: `GitHub declined the merge request (HTTP ${String(response.status)})${detail === null ? "" : `: ${detail}`}. Check App access, PR state and merge eligibility before retrying.`,
      };
    }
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
  | z.infer<typeof complete>
  | { status: "failed"; message: string }
  | { status: "unknown" | "pending" }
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
  const rejected = failed.safeParse(result);
  if (rejected.success) {
    return {
      status: "failed",
      message: cleanDetail(rejected.data.details.message),
    };
  }
  return { status: "unknown" };
}
