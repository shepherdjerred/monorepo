import { trpcErrorCode } from "@shepherdjerred/console-client";
import type { QueryOutcome } from "@shepherdjerred/loaded";
import { useRef } from "react";
import type { CaseCounts } from "@shepherdjerred/ops-model/support/contract.ts";
import type { InboxView } from "./inbox-model.ts";

export function viewCount(
  counts: CaseCounts | undefined,
  view: InboxView,
): number | undefined {
  switch (view) {
    case "needs-reply":
      return counts?.needsReply;
    case "drafts":
      return counts?.draftsToReview;
    case "overdue":
      return counts?.overdue;
    case "delivery-problems":
      return counts?.deliveryProblems;
    case "all":
    case "investigating":
    case "waiting-on-customer":
    case "resolved":
    case "tracker-followups":
      return undefined;
  }
}

export async function protectedResult<T>(
  load: () => Promise<T>,
): Promise<QueryOutcome<T>> {
  try {
    return { kind: "data", value: await load() };
  } catch (error) {
    const code = trpcErrorCode(error);
    if (
      code === "UNAUTHORIZED" ||
      code === "FORBIDDEN" ||
      code === "NOT_FOUND"
    ) {
      return { kind: "unavailable", error };
    }
    throw error;
  }
}

export function loadFailed(error: unknown, resource: string): string {
  const code = trpcErrorCode(error);
  if (code === "NOT_FOUND") return `${resource} does not exist.`;
  if (code === "UNAUTHORIZED" || code === "FORBIDDEN") {
    return `You do not have access to ${resource.toLowerCase()}.`;
  }
  return `Could not load ${resource.toLowerCase()}.`;
}

export function writeFailed(error: unknown): string {
  const code = trpcErrorCode(error);
  if (code === undefined)
    return "Support could not confirm the change. Retry to check the result.";
  switch (code) {
    case "CONFLICT":
      return "This case changed. Review the latest case before retrying.";
    case "FORBIDDEN":
    case "UNAUTHORIZED":
      return "You do not have permission for this action.";
    case "NOT_FOUND":
      return "This case does not exist.";
    case "BAD_REQUEST":
      return "Support rejected these values. Check the fields and try again.";
    default:
      return "Support could not confirm the change. Retry to check the result.";
  }
}

/** Keep the idempotency key when retrying the same payload after an unknown result. */
export function useRequestId() {
  const last = useRef<{ signature: string; id: string } | undefined>(undefined);
  function requestId(input: unknown): string {
    const signature = JSON.stringify(input);
    if (last.current?.signature === signature) return last.current.id;
    const id = crypto.randomUUID();
    last.current = { signature, id };
    return id;
  }
  function complete(): void {
    last.current = undefined;
  }
  return { requestId, complete };
}
