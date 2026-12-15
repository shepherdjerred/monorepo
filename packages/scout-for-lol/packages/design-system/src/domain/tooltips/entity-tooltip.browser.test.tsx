import { composeStories } from "@storybook/react-vite";
import { afterEach, describe, expect, test, vi } from "vitest";
import { cdp, page, userEvent } from "vitest/browser";
import { cleanup, render } from "vitest-browser-react";
import preview from "#storybook/preview.tsx";
import { expectBottomSheetGeometry } from "#src/storybook/browser.ts";
import * as entityTooltipStories from "./entity-tooltip.stories.tsx";

const { Delegated, Interactive, ThreeLayers } = composeStories(
  entityTooltipStories,
  preview,
);

const OPEN_DELAY = 350;
const CLOSE_DELAY = 150;

const layer = (name: string) => page.getByRole("dialog", { name, exact: true });

function dialogElements(name: string): HTMLElement[] {
  const result: HTMLElement[] = [];
  for (const element of document.querySelectorAll('[role="dialog"]')) {
    if (
      element instanceof HTMLElement &&
      (element.getAttribute("aria-label") === name ||
        element.getAttribute("aria-labelledby") !== null)
    ) {
      result.push(element);
    }
  }
  return result;
}

async function movePointerAway(): Promise<void> {
  await cdp().send("Input.dispatchMouseEvent", {
    type: "mouseMoved",
    x: 5,
    y: 700,
  });
}

async function tapElement(element: Element): Promise<void> {
  const rect = element.getBoundingClientRect();
  const x = rect.left + rect.width / 2;
  const y = rect.top + rect.height / 2;
  const session = cdp();
  await session.send("Emulation.setTouchEmulationEnabled", { enabled: true });
  await session.send("Input.dispatchTouchEvent", {
    type: "touchStart",
    touchPoints: [{ x, y }],
  });
  await session.send("Input.dispatchTouchEvent", {
    type: "touchEnd",
    touchPoints: [],
  });
}

afterEach(async () => {
  vi.useRealTimers();
  await cdp().send("Emulation.setTouchEmulationEnabled", { enabled: false });
  await movePointerAway();
  await cleanup();
  await page.viewport(1280, 720);
  if (globalThis.location.hash !== "") {
    globalThis.history.replaceState(
      null,
      "",
      `${globalThis.location.pathname}${globalThis.location.search}`,
    );
  }
});

async function hoverAhriWithFakeTimers(): Promise<void> {
  await render(<Interactive />);
  const trigger = page.getByRole("button", { name: "Ahri", exact: true });
  await expect.element(trigger).toBeVisible();
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  await userEvent.hover(trigger);
}

async function renderDelegatedTriggers(): Promise<{
  item: HTMLElement;
  link: HTMLElement;
}> {
  await render(<Delegated />);
  const item = document.querySelector('[data-game-fact="item/3118"]');
  const link = document.querySelector('[data-game-fact="champion/Ahri"]');
  if (!(item instanceof HTMLElement) || !(link instanceof HTMLElement)) {
    throw new TypeError("Expected delegated item and champion triggers in DOM");
  }
  await expect.poll(() => item.getAttribute("tabindex")).toBe("0");
  return { item, link };
}

describe("pointer", () => {
  test("hover opens a layer after the open delay, not before", async () => {
    await hoverAhriWithFakeTimers();

    await vi.advanceTimersByTimeAsync(OPEN_DELAY - 50);
    expect(dialogElements("Ahri")).toHaveLength(0);

    await vi.advanceTimersByTimeAsync(100);
    vi.useRealTimers();
    await expect.element(layer("Ahri")).toBeVisible();
    await expect
      .element(layer("Ahri").getByText("the Nine-Tailed Fox"))
      .toBeVisible();
  });

  test("leaving before the delay never opens it", async () => {
    await hoverAhriWithFakeTimers();
    await vi.advanceTimersByTimeAsync(OPEN_DELAY - 100);
    await movePointerAway();
    await vi.advanceTimersByTimeAsync(1000);
    expect(dialogElements("Ahri")).toHaveLength(0);
  });

  test("moving into a child keeps the parent open, and leaving closes both after the grace period", async () => {
    await render(<Interactive />);
    const trigger = page.getByRole("button", { name: "Ahri", exact: true });
    await expect.element(trigger).toBeVisible();

    await userEvent.hover(trigger);
    await expect.element(layer("Ahri")).toBeVisible();

    // Hover the Charm ability inside the champion layer.
    const charmButton = layer("Ahri").getByRole("button", { name: "Charm" });
    await expect.element(charmButton).toBeVisible();
    await userEvent.hover(charmButton);
    await expect.element(layer("Charm")).toBeVisible();

    // Into the child, then well past the grace period: both stay.
    await userEvent.hover(layer("Charm").getByText("Cooldown"));
    await new Promise((resolve) =>
      globalThis.setTimeout(resolve, CLOSE_DELAY * 4),
    );
    await expect.element(layer("Charm")).toBeVisible();
    await expect.element(layer("Ahri")).toBeVisible();

    // The child sits beside its parent, not over its middle.
    const parentBox = layer("Ahri").element().getBoundingClientRect();
    const childBox = layer("Charm").element().getBoundingClientRect();
    expect(childBox.x).toBeGreaterThan(parentBox.x + parentBox.width / 2);

    // Out of everything: nothing closes inside the grace period, all does after.
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    await movePointerAway();
    await vi.advanceTimersByTimeAsync(CLOSE_DELAY - 50);
    expect(document.querySelectorAll('[role="dialog"]').length).toBe(2);
    await vi.advanceTimersByTimeAsync(200);
    expect(document.querySelectorAll('[role="dialog"]').length).toBe(0);
  });
});

describe("keyboard", () => {
  test("a child layer follows its parent as it resizes, moves and scrolls", async () => {
    await page.viewport(1600, 1200);
    await render(<ThreeLayers />);
    const parent = layer("Ahri");
    const child = layer("Charm").filter({ hasText: "Ahri's E" });
    await expect.element(parent).toBeVisible();
    await expect.element(child).toBeVisible();
    const parentEl = parent.element();
    if (!(parentEl instanceof HTMLElement))
      throw new TypeError("Expected HTML tooltip");
    const initialParent = parentEl.getBoundingClientRect();
    const initialChild = child.element().getBoundingClientRect();
    parentEl.style.width = `${String(initialParent.width + 50)}px`;
    await expect
      .poll(() => child.element().getBoundingClientRect().x - initialChild.x)
      .toBeCloseTo(50, 0);
    const resizedChild = child.element().getBoundingClientRect();
    parentEl.style.transform = "translateX(30px)";
    await expect
      .poll(() => child.element().getBoundingClientRect().x - resizedChild.x)
      .toBeCloseTo(30, 0);
    parentEl.style.height = "200px";
    await expect.poll(() => parentEl.scrollHeight).toBeGreaterThan(240);
    const beforeScroll = child.element().getBoundingClientRect();
    parentEl.scrollTop = 40;
    await expect
      .poll(() => child.element().getBoundingClientRect().y - beforeScroll.y)
      .toBeCloseTo(-40, 0);
  });
  test("Escape closes only the top layer", async () => {
    await render(<ThreeLayers />);
    await expect.element(layer("Ahri")).toBeVisible();
    await expect.poll(() => layer("Charm").elements().length).toBe(2);

    // The keyword layer is the top one.
    await userEvent.keyboard("{Escape}");
    await expect.poll(() => layer("Charm").elements().length).toBe(1);
    await expect.element(layer("Ahri")).toBeVisible();

    await userEvent.keyboard("{Escape}");
    await expect.poll(() => layer("Charm").elements().length).toBe(0);
    await expect.element(layer("Ahri")).toBeVisible();

    await userEvent.keyboard("{Escape}");
    await expect.element(layer("Ahri")).not.toBeInTheDocument();
  });

  test("a part is reachable by keyboard and opens its own layer with focus in it", async () => {
    await render(<Interactive />);
    const trigger = page.getByRole("button", { name: "Ahri", exact: true });
    await expect.element(trigger).toBeVisible();
    await userEvent.tab();
    await expect.element(trigger).toHaveFocus();
    // Focus opens immediately and leaves focus on the trigger.
    await expect.element(layer("Ahri")).toBeVisible();
    await expect.element(trigger).toHaveFocus();

    // The right arrow moves focus into the layer, onto its first part. Wait
    // for the fact to load first: a layer still showing its skeleton has no
    // part to focus.
    const ahri = layer("Ahri");
    await expect
      .element(ahri.getByRole("button", { name: "Essence Theft" }))
      .toBeVisible();
    await userEvent.keyboard("{ArrowRight}");
    await expect
      .element(ahri.getByRole("button", { name: "Essence Theft" }))
      .toHaveFocus();

    // Tab to the Charm ability: its layer opens on focus.
    for (let press = 0; press < 3; press += 1) {
      await userEvent.tab();
    }
    const charmPart = ahri.getByRole("button", { name: "Charm" });
    await expect.element(charmPart).toHaveFocus();
    const charm = layer("Charm").filter({ hasText: "Ahri's E" });
    const keyword = layer("Charm").filter({ hasText: "Crowd control" });
    await expect.element(charm).toBeVisible();

    // Enter moves focus into that layer, onto the keyword it contains. The
    // keyword's own layer opens beside it as it takes focus.
    const charms = charm.getByRole("button", { name: "Charms" });
    await expect.element(charms).toBeVisible();
    await userEvent.keyboard("{Enter}");
    await expect.element(charms).toHaveFocus();
    await expect.element(keyword).toBeVisible();

    // Escape closes only the top layer: the keyword's, then the ability's,
    // which puts focus back on its part.
    await userEvent.keyboard("{Escape}");
    await expect.element(keyword).not.toBeInTheDocument();
    await expect.element(charm).toBeVisible();
    await userEvent.keyboard("{Escape}");
    await expect.element(charm).not.toBeInTheDocument();
    await expect.element(ahri).toBeVisible();
    await expect.element(charmPart).toHaveFocus();

    // Focus returning to the part does not reopen its layer.
    await new Promise((resolve) =>
      globalThis.setTimeout(resolve, OPEN_DELAY + 100),
    );
    await expect.element(charm).not.toBeInTheDocument();

    // A last Escape closes the champion layer and returns to the trigger.
    await userEvent.keyboard("{Escape}");
    await expect.element(ahri).not.toBeInTheDocument();
    await expect.element(trigger).toHaveFocus();
  });
});

describe("delegated", () => {
  test("one listener opens the tooltip of whichever marked element the pointer settles on", async () => {
    await render(<Delegated />);
    const item = document.querySelector('[data-game-fact="item/3118"]');
    const champion = document.querySelector('[data-game-fact="champion/Ahri"]');
    expect(item).not.toBeNull();
    expect(champion).not.toBeNull();
    if (!(item instanceof HTMLElement) || !(champion instanceof HTMLElement)) {
      return;
    }

    // Marked elements become reachable by keyboard; others are left alone.
    await expect.poll(() => item.getAttribute("tabindex")).toBe("0");
    expect(
      page.getByText("Not a trigger").element().hasAttribute("tabindex"),
    ).toBe(false);

    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    await userEvent.hover(item);
    await vi.advanceTimersByTimeAsync(OPEN_DELAY - 50);
    expect(document.querySelectorAll('[role="dialog"]').length).toBe(0);
    await vi.advanceTimersByTimeAsync(100);
    vi.useRealTimers();

    await expect.element(layer("Malignance")).toBeVisible();
    expect(item.getAttribute("aria-haspopup")).toBe("dialog");
    expect(item.getAttribute("aria-expanded")).toBe("true");

    // Moving to another marked element hands the one tooltip over.
    await userEvent.hover(champion);
    await expect.element(layer("Ahri")).toBeVisible();
    await expect.element(layer("Malignance")).not.toBeInTheDocument();
    // The element that held the tooltip lets go of its popup state.
    expect(item.hasAttribute("aria-haspopup")).toBe(false);
    expect(champion.getAttribute("aria-haspopup")).toBe("dialog");
    expect(champion.getAttribute("aria-expanded")).toBe("true");

    // Leaving closes it after the grace period.
    await movePointerAway();
    await expect.element(layer("Ahri")).not.toBeInTheDocument();
  });

  test("keyboard focus opens the layer at once and Escape closes it", async () => {
    const { item } = await renderDelegatedTriggers();

    await userEvent.tab();
    expect(document.activeElement).toBe(item);
    await expect.element(layer("Malignance")).toBeVisible();
    await userEvent.keyboard("{Escape}");
    await expect.element(layer("Malignance")).not.toBeInTheDocument();
  });

  test("tabbing to the next marked element hands the tooltip over at once", async () => {
    await renderDelegatedTriggers();

    await userEvent.tab();
    await expect.element(layer("Malignance")).toBeVisible();
    await userEvent.tab();
    await expect.element(layer("Malignance")).not.toBeInTheDocument();
    await expect.element(layer("Ahri")).toBeVisible();
    // Wait for Ahri's ability parts to load inside the portaled layer so Tab
    // off the last trigger on the page proves it does not step into the layer.
    await expect
      .element(layer("Ahri").getByRole("button", { name: "Essence Theft" }))
      .toBeVisible();
    await userEvent.tab();
    await expect.element(layer("Ahri")).not.toBeInTheDocument();
  });
});

describe("phone", () => {
  test("the first tap on a page-rendered trigger opens it, a link on the second tap follows", async () => {
    await page.viewport(390, 844);
    const { item, link } = await renderDelegatedTriggers();

    // Not a link: the first tap opens the bottom sheet.
    await tapElement(item);
    const sheet = layer("Malignance");
    await expect.element(sheet).toBeVisible();
    await userEvent.click(page.getByRole("button", { name: "Close" }));
    await expect.element(sheet).not.toBeInTheDocument();

    // A link: the first tap shows the layer and stays on the page.
    await tapElement(link);
    await expect.element(layer("Ahri")).toBeVisible();
    expect(globalThis.location.href).not.toContain("#ahri");
  });

  test("a keyboard opens the sheet from a page-rendered trigger, focus moves in and Escape returns it", async () => {
    await page.viewport(390, 844);
    const { item } = await renderDelegatedTriggers();
    const sheet = layer("Malignance");

    await userEvent.tab();
    expect(document.activeElement).toBe(item);
    await expect.poll(() => item.getAttribute("aria-haspopup")).toBe("dialog");
    // Focus alone shows nothing on a phone.
    await expect.element(sheet).not.toBeInTheDocument();

    for (const key of ["{Enter}", " "]) {
      await userEvent.keyboard(key);
      await expect.element(sheet).toBeVisible();
      expect(item.getAttribute("aria-expanded")).toBe("true");
      expect(sheet.element().querySelectorAll(":focus").length).toBe(1);

      await userEvent.keyboard("{Escape}");
      await expect.element(sheet).not.toBeInTheDocument();
      // The sheet restores focus asynchronously after it unmounts.
      await expect.poll(() => document.activeElement).toBe(item);
    }
  });

  test("a link takes the layer on focus and the second activation follows it", async () => {
    await page.viewport(390, 844);
    const { link } = await renderDelegatedTriggers();

    await userEvent.tab();
    await userEvent.tab();
    expect(document.activeElement).toBe(link);

    const popover = layer("Ahri");
    await expect.element(popover).toBeVisible();
    // Focus shows the layer; the arrow moves into it and Escape comes back.
    await userEvent.keyboard("{ArrowRight}");
    expect(
      document.querySelectorAll('[role="dialog"]:focus-within').length,
    ).toBe(1);
    await userEvent.keyboard("{Escape}");
    await expect.element(popover).not.toBeInTheDocument();
    expect(document.activeElement).toBe(link);
    expect(globalThis.location.href).not.toContain("#ahri");

    // Enter on the link itself follows it.
    await userEvent.keyboard("{Enter}");
    await expect.poll(() => globalThis.location.hash).toBe("#ahri");
  });

  test("a keyboard opens the sheet from a rendered trigger and Escape returns focus to it", async () => {
    await page.viewport(390, 844);
    await render(<Interactive />);
    const trigger = page.getByRole("button", { name: "Ahri", exact: true });
    await expect.element(trigger).toBeVisible();
    await userEvent.tab();
    await expect.element(trigger).toHaveFocus();
    const sheet = layer("Ahri");
    await expect.element(sheet).not.toBeInTheDocument();

    await userEvent.keyboard("{Enter}");
    await expect.element(sheet).toBeVisible();
    expect(sheet.element().querySelectorAll(":focus").length).toBe(1);
    await userEvent.keyboard("{Escape}");
    await expect.element(sheet).not.toBeInTheDocument();
    await expect.element(trigger).toHaveFocus();

    await userEvent.keyboard(" ");
    await expect.element(sheet).toBeVisible();
    expect(sheet.element().querySelectorAll(":focus").length).toBe(1);
    await userEvent.keyboard("{Escape}");
    await expect.element(trigger).toHaveFocus();
  });

  test("a tap opens a bottom sheet, a tapped part replaces its content, back returns", async () => {
    await page.viewport(390, 844);
    await render(<Interactive />);
    await userEvent.click(
      page.getByRole("button", { name: "Ahri", exact: true }),
    );

    const sheet = layer("Ahri");
    await expect.element(sheet).toBeVisible();
    await expect.element(sheet.getByText("the Nine-Tailed Fox")).toBeVisible();
    // The sheet is a bottom sheet: full width, flush with the bottom edge.
    await expectBottomSheetGeometry(() => sheet.element(), 390, 844);

    // A part replaces the content with a back control.
    await userEvent.click(sheet.getByRole("button", { name: "Charm" }));
    const charm = layer("Charm");
    await expect.element(charm.getByText("Ahri's E")).toBeVisible();
    const back = page.getByRole("button", { name: "Back to Ahri" });
    await expect.element(back).toBeVisible();

    // And again, down to the keyword, then back out one step at a time.
    await userEvent.click(charm.getByRole("button", { name: "Charms" }));
    await expect
      .element(page.getByRole("button", { name: "Back to Charm" }))
      .toBeVisible();
    await userEvent.click(page.getByRole("button", { name: "Back to Charm" }));
    await expect.element(page.getByText("Ahri's E")).toBeVisible();
    await userEvent.click(page.getByRole("button", { name: "Back to Ahri" }));
    await expect.element(page.getByText("the Nine-Tailed Fox")).toBeVisible();

    // Closing returns focus to the trigger.
    await userEvent.click(page.getByRole("button", { name: "Close" }));
    await expect.element(sheet).not.toBeInTheDocument();
    await expect
      .element(page.getByRole("button", { name: "Ahri", exact: true }))
      .toHaveFocus();
  });
});
