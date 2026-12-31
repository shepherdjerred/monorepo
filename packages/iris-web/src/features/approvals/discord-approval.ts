import type { ApprovalRequest } from "@shepherdjerred/iris-protocol/approvals";
import type { GrantButton } from "#src/features/approvals/grant-button.ts";

/** The chat-wide grant for one Discord identity, when this write allows one. */
export function discordChatButton(
  item: Pick<ApprovalRequest, "sessionId" | "details">,
): GrantButton | null {
  const identity = item.details["identity"];
  if (
    typeof identity !== "string" ||
    item.sessionId === "home" ||
    item.details["allowTimedGrant"] !== true
  ) {
    return null;
  }
  return {
    decision: "approve_chat",
    label: `Allow as ${identity} in chat`,
    ariaLabel: `Allow every Discord message as ${identity} in this chat`,
    busyLabel: "Approving…",
    variant: "primary",
    featured: true,
  };
}

export function formatDiscordScope(scopeKey: string): string {
  const rest = scopeKey.replace(/^discord:/u, "").trim();
  const parts = rest.split(":").filter((part) => part.length > 0);
  const [action, target, extra] = parts;
  if (action === "write" && target !== undefined) {
    return `Discord messages as ${target}`;
  }
  if (action === "send" && target !== undefined) {
    return `Discord channel #${target.replace(/^#+/u, "")}`;
  }
  if (action === "slash") {
    const cmd = (extra ?? target ?? "").replace(/^\/+/u, "");
    return cmd.length > 0 ? `Discord /${cmd}` : "Discord slash command";
  }
  if (action === "voice") {
    return target === undefined
      ? "Discord voice"
      : `Discord voice #${target.replace(/^#+/u, "")}`;
  }
  return parts.length > 0 ? `Discord · ${parts.join(" · ")}` : "Discord";
}
