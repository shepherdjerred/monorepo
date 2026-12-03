import { expect, type Page } from "@playwright/test";

/**
 * Elements a page marks with `data-game-fact="<kind>/<key>"` open one shared
 * tooltip. That tooltip moves from element to element, so the element holding
 * `aria-haspopup`, `aria-expanded` and `aria-controls` changes as the reader
 * does, and a sweep that counts them once and revisits them by index loses
 * its place. These triggers are audited on their own, each found again by its
 * own `data-game-fact` value on every visit.
 */

const TRIGGER = "[data-game-fact]";

/** The first fact of each kind, in page order: one sample per kind of tooltip. */
export function tooltipTriggerSamples(facts: readonly string[]): string[] {
  const samples = new Map<string, string>();
  for (const fact of facts) {
    const kind = fact.split("/")[0];
    if (kind !== undefined && !samples.has(kind)) samples.set(kind, fact);
  }
  return [...samples.values()];
}

/** The tooltips hydrate with the page; hovering before that opens nothing. */
async function waitForHydration(page: Page): Promise<void> {
  await page.waitForFunction(
    () => document.querySelector("astro-island[ssr]") === null,
  );
}

/** A phone has no hover: a tap opens the layer, or a bottom sheet. */
function isPhone(page: Page): boolean {
  const viewport = page.viewportSize();
  return viewport !== null && viewport.width < 640;
}

/**
 * Every kind of tooltip trigger on the page opens a named dialog when reached
 * the way its reader reaches it, announces it, and lets go of it on Escape.
 */
export async function assertTooltipTriggers(page: Page): Promise<void> {
  const facts = await page
    .locator(`${TRIGGER}:visible`)
    .evaluateAll((elements) =>
      elements.map((element) =>
        element instanceof HTMLElement
          ? (element.dataset["gameFact"] ?? "")
          : "",
      ),
    );
  if (facts.length === 0) return;
  await waitForHydration(page);

  for (const fact of tooltipTriggerSamples(facts)) {
    const trigger = page.locator(`[data-game-fact="${fact}"]:visible`).first();
    const name = await trigger.evaluate((element) =>
      element instanceof HTMLElement
        ? (element.dataset["gameFactName"] ?? null)
        : null,
    );
    expect(name, `${fact} names its tooltip`).not.toBeNull();
    await trigger.scrollIntoViewIfNeeded();
    await page.mouse.move(0, 0);
    if (isPhone(page)) {
      await trigger.tap();
    } else {
      await trigger.hover();
    }
    const dialog = page.getByRole("dialog", { name: name ?? "", exact: true });
    await expect(
      dialog,
      `${fact} opens a dialog named ${name ?? ""}`,
    ).toBeVisible();
    await expect(trigger).toHaveAttribute("aria-haspopup", "dialog");
    await page.keyboard.press("Escape");
    await expect(page.locator('[role="dialog"]:visible')).toHaveCount(0);
    await page.mouse.move(0, 0);
  }
}
