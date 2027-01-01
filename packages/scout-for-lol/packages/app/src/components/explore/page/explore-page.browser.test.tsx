import { composeStories } from "@storybook/react-vite";
import { afterEach, describe, expect, test, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { cleanup, render } from "vitest-browser-react";
import preview from "#storybook/preview.tsx";
import * as pageStories from "./explore-page.stories.tsx";

const { AnswerShared, AnswerWithRing, Landing, Working } = composeStories(
  pageStories,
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
