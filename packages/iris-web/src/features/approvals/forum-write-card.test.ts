import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test } from "vitest";
import { ForumWriteCard } from "#src/features/approvals/forum-write-card.tsx";

function render(details: Record<string, unknown>): string {
  return renderToStaticMarkup(
    createElement(ForumWriteCard, { details, compact: false }),
  );
}

describe("forum_write approvals", () => {
  test("shows the forum, title and full text of a new thread", () => {
    const message = `[B]Harvest fair[/B]\n${"Pumpkins. ".repeat(500)}The end`;
    const html = render({
      action: "post",
      forumId: "7",
      forumTitle: "News",
      title: "Harvest fair this weekend",
      message,
    });
    expect(html).toContain("News (forum 7)");
    expect(html).toContain("Harvest fair this weekend");
    expect(html).toContain(message);
  });

  test("names the thread and author for a reply and an edit", () => {
    expect(
      render({
        action: "reply",
        threadId: "41",
        threadTitle: "Weekly builds",
        message: "Thanks!",
      }),
    ).toContain("Weekly builds (thread 41)");
    expect(
      render({
        action: "edit",
        postId: "91",
        threadTitle: "Weekly builds",
        postAuthor: "Alex",
        message: "Fixed",
      }),
    ).toContain("Weekly builds (post 91 by Alex)");
  });
});
