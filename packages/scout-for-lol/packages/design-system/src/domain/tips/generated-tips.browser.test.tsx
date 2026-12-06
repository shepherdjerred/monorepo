import { composeStories } from "@storybook/react-vite";
import { afterEach, describe, expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import { cleanup, render } from "vitest-browser-react";
import preview from "#storybook/preview.tsx";
import { expectBottomSheetGeometry } from "#src/storybook/browser.ts";
import * as comboRowStories from "./combo-row.stories.tsx";
import * as generatedTipListStories from "./generated-tip-list.stories.tsx";
import * as tipTextStories from "./tip-text.stories.tsx";

const tipList = composeStories(generatedTipListStories, preview);
const comboRow = composeStories(comboRowStories, preview);
const tipText = composeStories(tipTextStories, preview);

function visibleListItems(): number {
  return [...document.querySelectorAll("ol > li")].filter(
    (element) => element instanceof HTMLElement && element.checkVisibility(),
  ).length;
}

afterEach(async () => {
  await cleanup();
  await page.viewport(1280, 720);
});

describe("pointer", () => {
  test("hovering a named ability in a tip opens that ability's tooltip", async () => {
    await render(<tipList.AhriGeneral />);
    await userEvent.hover(
      page.getByRole("button", { name: "Charm", exact: true }).first(),
    );
    const layer = page.getByRole("dialog", { name: "Charm", exact: true });
    await expect.element(layer).toBeVisible();
    await expect.element(layer.getByText("Ahri's E")).toBeVisible();
  });

  test("a keyword in a tip opens the keyword's own tooltip", async () => {
    await render(<tipText.KeywordOpen />);
    const layer = page.getByRole("dialog");
    await expect.element(layer).toBeVisible();
    expect(document.querySelectorAll('[role="dialog"]').length).toBe(1);
    await expect
      .element(layer.getByText("Keyword", { exact: true }))
      .toBeVisible();
  });

  test("hovering a combo step opens its ability", async () => {
    await render(<comboRow.Jax />);
    await userEvent.hover(
      page.getByRole("button", { name: "Jax Q", exact: true }).first(),
    );
    await expect
      .element(page.getByRole("dialog", { name: "Jax Q", exact: true }))
      .toBeVisible();
  });

  test("the other side is closed, and opens in place", async () => {
    await render(<tipList.AhriIntoZed />);
    const details = document.querySelector("details");
    expect(details).not.toBeNull();
    if (!(details instanceof HTMLDetailsElement)) return;
    expect(details.open).toBe(false);

    const before = visibleListItems();
    const summary = details.querySelector("summary");
    expect(summary).not.toBeNull();
    if (summary instanceof HTMLElement) {
      await userEvent.click(summary);
    }
    expect(details.open).toBe(true);
    expect(visibleListItems()).toBeGreaterThan(before);
  });
});

describe("phone", () => {
  test("a tap on a named ability opens a bottom sheet, and Close returns focus", async () => {
    await page.viewport(390, 844);
    await render(<tipList.AhriGeneral />);
    const trigger = page
      .getByRole("button", { name: "Charm", exact: true })
      .first();
    await userEvent.click(trigger);

    const sheet = page.getByRole("dialog", { name: "Charm", exact: true });
    await expect.element(sheet).toBeVisible();
    await expect.element(sheet.getByText("Ahri's E")).toBeVisible();
    await expectBottomSheetGeometry(() => sheet.element(), 390, 844);

    await userEvent.click(page.getByRole("button", { name: "Close" }));
    await expect.element(sheet).not.toBeInTheDocument();
    await expect.element(trigger).toHaveFocus();
  });

  test("a tap on a combo step opens a bottom sheet", async () => {
    await page.viewport(390, 844);
    await render(<comboRow.Jax />);
    await userEvent.click(
      page.getByRole("button", { name: "Jax Q", exact: true }).first(),
    );
    const sheet = page.getByRole("dialog", { name: "Jax Q", exact: true });
    await expect.element(sheet).toBeVisible();
    const box = sheet.element().getBoundingClientRect();
    expect(box.width).toBe(390);
  });

  const phoneWidthStories = [
    ["domain-generatedtiplist--long-text", tipList.LongText],
    ["domain-generatedtiplist--ahri-into-zed", tipList.AhriIntoZed],
    ["domain-comborow--long-text", comboRow.LongText],
    ["domain-comborow--talon", comboRow.Talon],
    [
      "domain-comborow--reference-in-phone-width",
      comboRow.ReferenceInPhoneWidth,
    ],
  ] as const;

  for (const [name, Story] of phoneWidthStories) {
    test(`${name} does not scroll sideways`, async () => {
      await page.viewport(390, 844);
      await render(<Story />);
      const overflow =
        document.documentElement.scrollWidth -
        document.documentElement.clientWidth;
      expect(overflow).toBeLessThanOrEqual(0);
    });
  }
});
