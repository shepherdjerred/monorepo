import { composeStories } from "@storybook/react-vite";
import { afterEach, expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import { cleanup, render } from "vitest-browser-react";
import preview from "#storybook/preview.tsx";
import * as bottomSheetStories from "./bottom-sheet.stories.tsx";

const { Default } = composeStories(bottomSheetStories, preview);

afterEach(async () => {
  await cleanup();
  await page.viewport(1280, 720);
});

test("bottom sheet opens, traps focus and closes from every dismissal", async () => {
  await page.viewport(390, 844);
  await render(<Default />);

  const trigger = page.getByRole("button", { name: "More filters" });
  await userEvent.click(trigger);

  const sheet = page.getByRole("dialog", { name: "More filters" });
  await expect.element(sheet).toBeVisible();

  // The close button is a 44px target.
  const close = sheet.getByRole("button", { name: "Close" });
  const box = close.element().getBoundingClientRect();
  expect(box.width).toBeGreaterThanOrEqual(44);
  expect(box.height).toBeGreaterThanOrEqual(44);

  // Focus stays inside the sheet however far the reader tabs.
  for (let press = 0; press < 12; press += 1) {
    await userEvent.tab();
    expect(
      document.querySelectorAll('[role="dialog"]:focus-within').length,
    ).toBe(1);
  }

  // Escape closes and returns focus to the trigger.
  await userEvent.keyboard("{Escape}");
  await expect.element(sheet).not.toBeInTheDocument();
  await expect.element(trigger).toHaveFocus();

  // A press on the backdrop closes it.
  await userEvent.click(trigger);
  await expect.element(sheet).toBeVisible();
  // Radix focuses the sheet once its dismissal handlers are live.
  await expect
    .element(sheet.getByRole("button", { name: "Close" }))
    .toHaveFocus();
  const overlay = document.querySelector(".scout-overlay");
  expect(overlay).not.toBeNull();
  if (overlay instanceof HTMLElement) {
    await userEvent.click(overlay, { position: { x: 195, y: 40 } });
  }
  await expect.element(sheet).not.toBeInTheDocument();

  // The close button closes it.
  await userEvent.click(trigger);
  await userEvent.click(sheet.getByRole("button", { name: "Close" }));
  await expect.element(sheet).not.toBeInTheDocument();
});
