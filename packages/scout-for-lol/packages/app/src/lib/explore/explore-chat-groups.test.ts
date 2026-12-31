import { describe, expect, test } from "vitest";
import {
  chatDay,
  filterChats,
  groupChats,
} from "#src/lib/explore/explore-chat-groups.ts";
import { ExploreConversationSchema } from "@scout-for-lol/data";

const NOW = new Date(2026, 0, 9, 15, 0);

function chat(title: string, updated: Date) {
  return ExploreConversationSchema.parse({
    id: crypto.randomUUID(),
    title,
    shareToken: null,
    sharedLeafId: null,
    createdAt: updated.toISOString(),
    updatedAt: updated.toISOString(),
  });
}

const CHATS = [
  chat("Duo partners", new Date(2026, 0, 9, 9)),
  chat("Last night", new Date(2026, 0, 8, 23)),
  chat("Early this month", new Date(2026, 0, 2, 12)),
  chat("Ahri by patch", new Date(2025, 11, 20, 12)),
];

describe("Explore chat groups", () => {
  test("groups the past seven days, then by month", () => {
    expect(
      groupChats(CHATS, NOW).map((group) => [
        group.label,
        group.conversations.map((conversation) => conversation.title),
      ]),
    ).toEqual([
      ["This week", ["Duo partners", "Last night"]],
      ["January", ["Early this month"]],
      ["December 2025", ["Ahri by patch"]],
    ]);
  });

  test("names the day of a chat", () => {
    expect(
      CHATS.map((conversation) => chatDay(conversation.updatedAt, NOW)),
    ).toEqual(["Today", "Yesterday", "Jan 2", "Dec 20, 2025"]);
  });

  test("finds chats by title, whatever the case", () => {
    expect(
      filterChats(CHATS, " AHRI ").map((conversation) => conversation.title),
    ).toEqual(["Ahri by patch"]);
    expect(filterChats(CHATS, "")).toHaveLength(4);
  });
});
