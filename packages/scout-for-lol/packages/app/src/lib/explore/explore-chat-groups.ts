import type { ExploreConversation } from "@scout-for-lol/data";

const DAY_MS = 24 * 60 * 60 * 1000;

/** The most chats `explore.list` returns. It gives no total past this. */
export const EXPLORE_CHAT_LIST_LIMIT = 100;

export type ChatGroup = { label: string; conversations: ExploreConversation[] };

function startOfDay(at: Date): number {
  return new Date(at.getFullYear(), at.getMonth(), at.getDate()).getTime();
}

/**
 * Chats by last activity: the past seven days, then one group a month. Months
 * of another year carry the year, so two Decembers stay apart.
 */
export function groupChats(
  conversations: readonly ExploreConversation[],
  now = new Date(),
): ChatGroup[] {
  const weekStart = startOfDay(now) - 6 * DAY_MS;
  const groups = new Map<string, ExploreConversation[]>();
  for (const conversation of conversations) {
    const updated = new Date(conversation.updatedAt);
    const label =
      updated.getTime() >= weekStart
        ? "This week"
        : updated.toLocaleDateString("en-US", {
            month: "long",
            ...(updated.getFullYear() === now.getFullYear()
              ? {}
              : { year: "numeric" }),
          });
    const group = groups.get(label);
    if (group === undefined) groups.set(label, [conversation]);
    else group.push(conversation);
  }
  return [...groups].map(([label, members]) => ({
    label,
    conversations: members,
  }));
}

export function filterChats(
  conversations: readonly ExploreConversation[],
  search: string,
): ExploreConversation[] {
  const needle = search.trim().toLowerCase();
  return conversations.filter((conversation) =>
    conversation.title.toLowerCase().includes(needle),
  );
}

/** "Today", "Yesterday", or the date. */
export function chatDay(updatedAt: string, now = new Date()): string {
  const updated = new Date(updatedAt);
  const today = startOfDay(now);
  if (updated.getTime() >= today) return "Today";
  if (updated.getTime() >= today - DAY_MS) return "Yesterday";
  return updated.toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    ...(updated.getFullYear() === now.getFullYear() ? {} : { year: "numeric" }),
  });
}
