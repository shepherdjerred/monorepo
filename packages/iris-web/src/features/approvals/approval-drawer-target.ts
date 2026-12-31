import type { ApprovalRequest } from "@shepherdjerred/iris-protocol/approvals";
import type { SessionMeta } from "@shepherdjerred/iris-protocol/sessions";

export function labelForSession(
  sessionId: string,
  sessionsById: ReadonlyMap<string, SessionMeta>,
): string {
  const found = sessionsById.get(sessionId);
  if (found !== undefined) return found.kind === "home" ? "Home" : found.title;
  return sessionId === "home" ? "Home" : sessionId;
}

const Missing = {
  pending: "Loading approval…",
  error: "Could not load the approval.",
  success: "This approval is no longer pending.",
};

export function selectPendingApproval(
  items: readonly ApprovalRequest[] | undefined,
  target: string | null,
  status: keyof typeof Missing,
) {
  const pending = items ?? [];
  return target === null
    ? { pending, notice: undefined }
    : {
        pending: pending.filter((item) => item.id === target),
        notice: Missing[status],
      };
}
