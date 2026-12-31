import type { ApprovalRequest } from "@shepherdjerred/iris-protocol/approvals";
import type { StreamEvent } from "@shepherdjerred/iris-protocol/events";
import type { IrisMessage } from "@shepherdjerred/iris-protocol/messages";
import type { ActivityContent, ApnsClient } from "#src/node/apns.ts";
import {
  extractMessageText,
  formatPushReplySnippet,
} from "#src/node/declarative-push.ts";
import type { ApprovalSqliteStore } from "#src/store/approval-store.ts";
import type { AppleActivity, IosSqliteStore } from "#src/store/ios-store.ts";
import type { SessionStreamState } from "#src/store/session-state-cache.ts";

type MobileRunStore = {
  readonly ios: Pick<IosSqliteStore, "activities" | "advanceActivities">;
  readonly approvals: Pick<ApprovalSqliteStore, "listPendingApprovals">;
  readonly apns: Pick<ApnsClient, "updateActivity">;
  readonly loadSessionState: (sessionId: string) => Promise<SessionStreamState>;
};

type StatusContext = Pick<
  SessionStreamState,
  "activeMessageId" | "pendingQuestion" | "plan"
>;

export function mobileRunStatus(
  message: IrisMessage,
  state: StatusContext,
  approvals: readonly ApprovalRequest[],
  interrupted: boolean,
): ActivityContent["status"] {
  if (message.status === "complete") return "done";
  if (
    interrupted ||
    message.status === "error" ||
    message.status === "aborted"
  ) {
    return "failed";
  }
  if (
    (state.activeMessageId === message.id &&
      (state.pendingQuestion !== null ||
        (state.plan?.status === "awaiting_approval" &&
          state.plan.updatedAt >= message.createdAt))) ||
    approvalForMessage(message, approvals) !== undefined ||
    embeddedApprovalId(message) !== undefined
  ) {
    return "needsYou";
  }
  return "running";
}

export function embeddedApprovalId(message: IrisMessage): string | undefined {
  for (const part of message.parts) {
    if (
      part.type === "tool" &&
      part.state === "approval_requested" &&
      part.approvalId?.startsWith("req_") === true
    ) {
      return part.approvalId;
    }
  }
  return undefined;
}

export function approvalForMessage(
  message: IrisMessage,
  approvals: readonly ApprovalRequest[],
): ApprovalRequest | undefined {
  return approvals.find(
    (approval) =>
      approval.sessionId === message.sessionId &&
      message.parts.some(
        (part) =>
          part.type === "tool" &&
          (part.approvalId === approval.id ||
            part.toolCallId === approval.toolCallId),
      ),
  );
}

export function mobileRunAnswer(message: IrisMessage): string | null {
  return formatPushReplySnippet(extractMessageText(message.parts), 500) || null;
}

export function mobileRequestTurn(
  messages: readonly IrisMessage[],
  id: string,
) {
  const user = messages.find(
    (message) =>
      message.role === "user" &&
      message.source === "ios" &&
      message.clientTempId === id,
  );
  const userMessageId = user?.id;
  const answer = messages.findLast(
    (message) =>
      message.role === "assistant" && message.parentMessageId === userMessageId,
  );
  return { user, answer };
}

export function mobileRunUpdatedAt(
  message: IrisMessage,
  state: StatusContext,
  status: ActivityContent["status"],
  approval: ApprovalRequest | undefined,
): string {
  if (approval !== undefined) return approval.createdAt;
  if (status === "needsYou" && state.activeMessageId === message.id) {
    return (
      state.pendingQuestion?.createdAt ??
      state.plan?.updatedAt ??
      message.updatedAt
    );
  }
  return message.updatedAt;
}

const MobileRunEvents: ReadonlySet<StreamEvent["type"]> = new Set([
  "approval_requested",
  "approval_resolved",
  "plan_updated",
  "plan_responded",
  "question_answered",
  "question_requested",
  "run_aborted",
  "run_completed",
  "run_error",
  "turn_steered",
]);

function affectsMobileRun(event: StreamEvent): boolean {
  if (event.type === "run_completed" && event.followUpPending === true) {
    return false;
  }
  return MobileRunEvents.has(event.type);
}

export function publishMobileRunEvent(
  store: MobileRunStore,
  event: StreamEvent,
): void {
  if (!affectsMobileRun(event)) return;
  if (event.type === "turn_steered") {
    store.ios.advanceActivities(
      event.sessionId,
      event.previousAssistantMessageId,
      event.nextAssistantMessage.id,
    );
  }
  publishMobileActivities(
    store,
    store.ios.activities(event.sessionId),
    event.timestamp,
  );
}

export function publishMobileActivities(
  store: MobileRunStore,
  activities: readonly AppleActivity[],
  updatedAt: string,
  interrupted = false,
): void {
  for (const activity of activities) {
    Promise.resolve(
      publishMobileActivity(store, activity, updatedAt, interrupted),
    ).catch((error: unknown) => {
      const kind = error instanceof Error ? error.name : "Unknown error";
      console.warn("[iris] Live Activity update could not be delivered", kind);
    });
  }
}

async function publishMobileActivity(
  store: MobileRunStore,
  activity: AppleActivity,
  updatedAt: string,
  interrupted: boolean,
): Promise<void> {
  const state = await store.loadSessionState(activity.sessionId);
  const message = state.messages.find((item) => item.id === activity.messageId);
  const status =
    message === undefined
      ? "failed"
      : mobileRunStatus(
          message,
          state,
          store.approvals.listPendingApprovals(),
          interrupted,
        );
  await store.apns.updateActivity(activity, { status, updatedAt });
}
