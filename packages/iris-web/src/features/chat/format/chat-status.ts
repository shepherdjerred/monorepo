import type { SessionStreamSnapshot } from "#src/sync/stream-store.ts";

export type ChatStatusIndicator = {
  readonly kind: "banner" | "thinking";
  readonly label: string;
};

export function computeStatusLabel(
  snapshot: SessionStreamSnapshot,
  quietElapsed: boolean,
): ChatStatusIndicator | null {
  if (snapshot.connectionState === "reconnecting") {
    return { kind: "banner", label: "Reconnecting to Iris daemon…" };
  }
  if (snapshot.stream.pendingQuestion !== null) {
    return { kind: "banner", label: "Waiting for your answer…" };
  }
  if (snapshot.stream.plan?.status === "awaiting_approval") {
    return { kind: "banner", label: "Waiting for plan approval…" };
  }
  if (snapshot.stream.activeStreamId === null) return null;
  if (snapshot.pendingApprovalCount > 0) {
    return { kind: "banner", label: "Waiting for your approval in Approvals…" };
  }
  const activeAssistant =
    (snapshot.stream.activeMessageId === null
      ? undefined
      : snapshot.stream.messages.find(
          (m) => m.id === snapshot.stream.activeMessageId,
        )) ??
    [...snapshot.stream.messages]
      .reverse()
      .find((m) => m.role === "assistant" && m.status === "streaming");
  if (activeAssistant?.role === "assistant") {
    const hasVisibleOrActivity = activeAssistant.parts.some(
      (p) =>
        (p.type === "text" && p.text.trim() !== "") ||
        p.type === "ui_widget" ||
        p.type === "file" ||
        p.type === "tool" ||
        (p.type === "reasoning" &&
          (p.text.trim() !== "" || p.state === "streaming")),
    );
    if (hasVisibleOrActivity) return null;
  }
  return quietElapsed ? { kind: "thinking", label: "Iris is thinking…" } : null;
}
