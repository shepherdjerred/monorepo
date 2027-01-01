import type { ActiveBranchEntry } from "@shepherdjerred/iris-protocol/branch";

export function extractPlainText(entry: ActiveBranchEntry): string {
  return entry.message.parts
    .filter((part) => part.type === "text")
    .map((part) => part.text)
    .join("\n\n");
}

function localCalendarKey(d: Date): string {
  return `${String(d.getFullYear())}-${String(d.getMonth())}-${String(d.getDate())}`;
}

export function getDateDividerForIndex(
  entries: readonly ActiveBranchEntry[],
  index: number,
  nowMs: number,
): string | null {
  const entry = entries[index];
  if (entry === undefined) return null;
  const currDate = new Date(entry.message.createdAt);
  if (Number.isNaN(currDate.getTime())) return null;
  const currKey = localCalendarKey(currDate);
  const now = new Date(nowMs);
  if (index === 0) {
    if (currKey === localCalendarKey(now)) return null;
  } else {
    const prev = entries[index - 1];
    const prevDate =
      prev === undefined ? null : new Date(prev.message.createdAt);
    if (
      prevDate !== null &&
      !Number.isNaN(prevDate.getTime()) &&
      currKey === localCalendarKey(prevDate)
    ) {
      return null;
    }
  }
  const diffDays = Math.round(
    (new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime() -
      new Date(
        currDate.getFullYear(),
        currDate.getMonth(),
        currDate.getDate(),
      ).getTime()) /
      86_400_000,
  );
  if (diffDays === 0) return "Today";
  if (diffDays === 1) return "Yesterday";
  return new Intl.DateTimeFormat(undefined, {
    weekday: "short",
    month: "short",
    day: "numeric",
    ...(currDate.getFullYear() === now.getFullYear()
      ? {}
      : { year: "numeric" }),
  }).format(currDate);
}

export function formatMessageTime(iso: string) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return { short: null, full: null };
  return {
    short: new Intl.DateTimeFormat(undefined, {
      hour: "numeric",
      minute: "2-digit",
    }).format(date),
    full: new Intl.DateTimeFormat(undefined, {
      dateStyle: "medium",
      timeStyle: "short",
    }).format(date),
  };
}

export function getConsecutiveAssistantDivider(
  entries: readonly ActiveBranchEntry[],
  index: number,
) {
  if (index <= 0) return null;
  const curr = entries[index]?.message;
  const prev = entries[index - 1]?.message;
  if (curr === undefined || prev === undefined) return null;
  if (curr.role !== "assistant" || prev.role !== "assistant") return null;
  if (curr.source === "heartbeat") return null;
  const formatted = formatMessageTime(curr.createdAt);
  return {
    label: "Follow-up",
    time: formatted.short,
    fullTime: formatted.full,
  };
}

export function canRegenerateAssistantEntry(
  entries: readonly ActiveBranchEntry[],
  index: number,
): boolean {
  const curr = entries[index]?.message;
  if (curr?.role !== "assistant") return false;
  if (curr.source === "heartbeat" || curr.parentMessageId === null) {
    return false;
  }
  const prev = entries[index - 1]?.message;
  if (prev?.id === curr.parentMessageId) return prev.role === "user";
  const parent = entries.find((e) => e.message.id === curr.parentMessageId);
  return parent?.message.role === "user";
}
