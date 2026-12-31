import { composeStories } from "@storybook/react-vite";
import { afterEach, describe, expect, test, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { cleanup, render } from "vitest-browser-react";
import preview from "#storybook/preview.tsx";
import * as pageStories from "./explore-page.stories.tsx";
import * as sharedStories from "./explore-shared-page.stories.tsx";

const { AnswerShared, AnswerWithRing, Landing, MakingSomething, Working } =
  composeStories(pageStories, preview);
const { MatchDetails, SharedChat, SharedChatUnavailable } = composeStories(
  sharedStories,
  preview,
);

const button = (name: string) =>
  page.getByRole("button", { name, exact: true });
const item = (name: string) =>
  page.getByRole("menuitem", { name, exact: true });

function chatOf(shared: boolean) {
  return {
    shared,
    sharing: false,
    revoking: false,
    onShare: vi.fn(),
    onRevoke: vi.fn(),
    onExport: vi.fn(),
    reportGuildIds: new Set<string>(),
  };
}

afterEach(async () => {
  await cleanup();
});

describe("Explore answer", () => {
  test("keeps every answer action within reach", async () => {
    const onRegenerate = vi.fn();
    await render(<AnswerWithRing actions={{ onRegenerate }} />);

    await userEvent.click(button("More options"));
    await expect.element(item("Copy")).toBeVisible();
    await expect.element(item("Download chat")).toBeVisible();
    await userEvent.click(item("Answer again"));
    expect(onRegenerate).toHaveBeenCalledOnce();

    await userEvent.click(button("More options"));
    await userEvent.click(item("Expand result"));
    await expect
      .element(page.getByRole("dialog", { name: "Query result" }))
      .toBeVisible();
    await userEvent.click(button("Chart"));
    await expect
      .element(page.getByRole("combobox", { name: "Chart type" }))
      .toBeVisible();
  });

  test("switches to the table and back without losing focus", async () => {
    await render(<AnswerWithRing />);
    await userEvent.click(button("Table"));
    await expect.element(page.getByRole("table")).toBeVisible();
    await expect.element(button("Table")).toHaveFocus();
    await userEvent.click(button("Chart"));
    await expect
      .element(page.getByText("RiverQuartz, 16 of 24 won"))
      .toBeVisible();
  });

  test("shows the query and steps on request", async () => {
    await render(<AnswerWithRing />);
    await userEvent.click(button("How it's worked out"));
    await expect.element(page.getByText("ScoutQL query")).toBeVisible();
  });

  test("offers a weekly report only to someone who may create one", async () => {
    const onFollowUp = vi.fn();
    await render(<AnswerWithRing actions={{ onFollowUp }} />);
    await userEvent.click(button("Make it weekly"));
    expect(onFollowUp).toHaveBeenCalledWith("Make this a weekly report");
    await cleanup();

    await render(
      <AnswerWithRing actions={{ onFollowUp }} chat={chatOf(false)} />,
    );
    await expect.element(button("Share")).toBeVisible();
    expect(button("Make it weekly").query()).toBeNull();
  });

  test("offers no weekly report of something it prepared", async () => {
    await render(<MakingSomething actions={{ onFollowUp: vi.fn() }} />);
    await expect.element(button("Post to Discord")).toBeVisible();
    expect(button("Make it weekly").query()).toBeNull();
  });
});

describe("Explore sharing", () => {
  test("says in the open chat that it is shared, and can stop", async () => {
    const chat = chatOf(true);
    await render(<AnswerShared chat={chat} />);
    await expect
      .element(page.getByText("Shared", { exact: true }))
      .toBeVisible();
    await userEvent.click(button("Copy link"));
    expect(chat.onShare).toHaveBeenCalledOnce();
    await userEvent.click(button("More options"));
    await userEvent.click(item("Stop sharing"));
    expect(chat.onRevoke).toHaveBeenCalledOnce();
  });
});

describe("Explore page", () => {
  test("asks a starter, and offers only what the reader may make", async () => {
    await render(<Landing />);
    await expect
      .element(page.getByRole("heading", { level: 1 }))
      .toHaveTextContent("What do you want to know?");
    await expect.element(button("Start a competition")).toBeVisible();
    await expect.element(button("Dare a friend")).toBeVisible();
    await expect.element(button("See all 6")).toBeVisible();
  });

  test("announces the work and offers a stop", async () => {
    await render(<Working />);
    await expect.element(page.getByText("Reading games")).toBeVisible();
    await expect.element(button("Stop")).toBeEnabled();
  });
});

describe("Explore making something", () => {
  test("shows a change in the facts before anything is started", async () => {
    await render(<MakingSomething />);
    await expect.element(page.getByText("Most Ahri wins")).toBeVisible();
    await expect
      .element(
        page.getByText(
          "RiverQuartz, TidalWren, Oakheart, FernHollow, PebbleDrift",
        ),
      )
      .toBeVisible();
    await expect.element(button("Start it")).toBeEnabled();

    await userEvent.click(button("Change"));
    await userEvent.fill(
      page.getByRole("textbox", { name: "Title" }),
      "Ahri month",
    );
    await userEvent.click(
      page.getByRole("checkbox", { name: "All tracked players" }),
    );
    await expect
      .element(page.getByRole("heading", { name: "Ahri month" }))
      .toBeVisible();
    await expect
      .element(page.getByText("All tracked players, up to 100"))
      .toBeVisible();

    await userEvent.click(button("Change"));
    expect(page.getByRole("textbox", { name: "Title" }).query()).toBeNull();
  });
});

describe("Explore making something on a phone", () => {
  test("lets Start it scroll clear of the ask box", async () => {
    await page.viewport(390, 844);
    await render(<MakingSomething />);
    await expect.element(button("Start it")).toBeVisible();
    window.scrollTo(0, document.documentElement.scrollHeight);
    const start = button("Start it").element().getBoundingClientRect();
    const box = page
      .getByRole("textbox")
      .element()
      .closest("form")
      ?.getBoundingClientRect();
    if (box === undefined) throw new Error("The ask box has no form");
    expect(start.top).toBeGreaterThan(0);
    expect(start.bottom).toBeLessThan(box.top);
    // Nothing else sits over it either, such as the jump button or the fade.
    for (const x of [start.left + 8, start.right - 8]) {
      const hit = document.elementFromPoint(x, (start.top + start.bottom) / 2);
      expect(button("Start it").element().contains(hit)).toBe(true);
    }
  });
});

describe("A shared chat", () => {
  test("shows the chat and one way on, and nothing to change it with", async () => {
    await render(<SharedChat />);
    await expect
      .element(page.getByRole("heading", { level: 1 }))
      .toHaveTextContent("Who should I duo with?");
    await expect
      .element(page.getByText("Shared chat · Asked Aug 14, 2026"))
      .toBeVisible();
    await expect
      .element(page.getByRole("link", { name: "Open Explore" }))
      .toBeVisible();
    expect(button("Share").query()).toBeNull();
    expect(button("Try again").query()).toBeNull();
    expect(page.getByRole("textbox").query()).toBeNull();
  });

  test("says when the link no longer works", async () => {
    await render(<SharedChatUnavailable />);
    await expect
      .element(page.getByRole("heading", { level: 1 }))
      .toHaveTextContent("This chat isn't available");
    await expect
      .element(page.getByRole("link", { name: "Open Explore" }))
      .toBeVisible();
  });
});

describe("A game from a chat", () => {
  test("names the game and lets the reader pick a player", async () => {
    await render(<MatchDetails />);
    await expect
      .element(page.getByRole("heading", { level: 1 }))
      .toHaveTextContent("Ranked Solo");
    await userEvent.selectOptions(
      page.getByRole("combobox", { name: "Player" }),
      "RiverQuartz · Ahri",
    );
    await expect
      .element(page.getByRole("heading", { name: "RiverQuartz · Ahri" }))
      .toBeVisible();
  });
});
