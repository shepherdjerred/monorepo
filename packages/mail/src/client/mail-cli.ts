import type { ConnectionState } from "@shepherdjerred/console-ui";
import type { AdminOverviewResponse } from "@shepherdjerred/mail/shared/contract.ts";

const SAFE_SHELL_TOKEN = /^[\w.:/@-]+$/u;

function quoteShellArg(value: string): string {
  if (value.length > 0 && SAFE_SHELL_TOKEN.test(value)) {
    return value;
  }
  return `'${value.replaceAll("'", String.raw`'\''`)}'`;
}

/** Builds the `toolkit mail show` command for inspecting one message. */
export function buildMailShowCommand(id: string): string {
  return `toolkit mail show ${quoteShellArg(id)}`;
}

/** Builds the `toolkit mail retry` command for re-queueing one message. */
export function buildMailRetryCommand(id: string): string {
  return `toolkit mail retry ${quoteShellArg(id)}`;
}

/** Steps backward (`prev` / `[`) or forward (`next` / `]`) through a message list. */
export function stepPreviewMessageId(
  items: readonly { readonly id: string }[],
  currentId: string | null,
  direction: "prev" | "next",
): string | null {
  if (currentId === null || items.length === 0) {
    return null;
  }
  const index = items.findIndex((item) => item.id === currentId);
  if (index === -1) {
    return null;
  }
  const targetIndex = direction === "prev" ? index - 1 : index + 1;
  return items[targetIndex]?.id ?? currentId;
}

/**
 * Returns the live `StatusDot` descriptor when queued or sending messages exist;
 * returns `null` when no in-flight messages are queued or currently sending.
 */
export function buildOutboxLiveStatus(
  overview: AdminOverviewResponse | undefined,
): { readonly state: ConnectionState; readonly label: string } | null {
  if (overview === undefined) {
    return null;
  }
  const { queued, sending } = overview.counts;
  if (queued <= 0 && sending <= 0) {
    return null;
  }
  const parts: string[] = [];
  if (sending > 0) {
    parts.push(`${String(sending)} sending`);
  }
  if (queued > 0) {
    parts.push(`${String(queued)} queued`);
  }
  return {
    state: sending > 0 ? "live" : "connecting",
    label: parts.join(" · "),
  };
}
