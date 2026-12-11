import { expect, test } from "@playwright/test";
import { z } from "zod";

// Keyboard navigation is desktop-only; the mobile project ignores *.desktop.spec.ts.
test("the keyboard moves a real focus through the list and steps back out of an issue", async ({
  page,
}) => {
  await page.goto("/issues?sort=created");
  const rows = page.locator("a[data-issue-row]");
  await expect(rows.first()).toBeVisible();
  await page.keyboard.press("Tab");
  await expect(
    page.getByRole("link", { name: "Skip to content", exact: true }),
  ).toBeFocused();
  await page.keyboard.press("j");
  await expect(rows.nth(0)).toBeFocused();
  await page.keyboard.press("j");
  await expect(rows.nth(1)).toBeFocused();
  await expect(rows.nth(1)).toHaveAttribute("aria-current", "true");
  await expect(rows.nth(0)).not.toHaveAttribute("aria-current", "true");
  await rows.nth(4).hover();
  await expect(rows.nth(1)).toHaveAttribute("aria-current", "true");
  await page.keyboard.press("k");
  await expect(rows.nth(0)).toBeFocused();
  const identifier = await rows.nth(0).getAttribute("data-issue-row");
  if (identifier === null) throw new Error("The focused row has no issue");
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(new RegExp(`peek=${identifier}$`, "u"));
  await expect(page.getByRole("dialog")).toContainText(identifier);
  await page.keyboard.press("Escape");
  await expect(page).toHaveURL(/\/issues\?sort=created$/u);
  await expect(rows.nth(0)).toBeFocused();

  await page.keyboard.press("Enter");
  await page
    .getByRole("dialog")
    .getByRole("link", { name: "Open full issue", exact: true })
    .click();
  await expect(page).toHaveURL(new RegExp(`/issues/${identifier}$`, "u"));
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  // Escape steps back through this tab's history instead of resetting the list.
  await page.keyboard.press("Escape");
  await expect(page).toHaveURL(
    new RegExp(String.raw`/issues\?sort=created&peek=${identifier}$`, "u"),
  );
  await expect(page.getByRole("dialog")).toContainText(identifier);
  await page.keyboard.press("Escape");
  await expect(page).toHaveURL(/\/issues\?sort=created$/u);
  await expect(page.getByRole("dialog")).toHaveCount(0);
});

test("Escape on an issue opened directly returns to the issue list", async ({
  page,
}) => {
  await page.goto("/issues/AI-1");
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page).toHaveURL(/\/issues$/u);
});

test("] on an issue page steps to the next issue and keeps the address's team", async ({
  page,
}) => {
  // The first issue of the team's list in the order the issue page steps by.
  const input = encodeURIComponent(
    JSON.stringify({ teamKey: "AI", limit: 100 }),
  );
  const response = await page.request.get(`/trpc/issues.list?input=${input}`);
  const listed = z
    .object({
      result: z.object({
        data: z.object({
          items: z.array(z.object({ identifier: z.string() })).min(2),
        }),
      }),
    })
    .parse(await response.json()).result.data.items;
  const [first, second] = listed;
  if (first === undefined || second === undefined) {
    throw new Error("The AI team needs two issues");
  }
  const listReady = Promise.withResolvers<boolean>();
  const requestStarted = Promise.withResolvers<boolean>();
  await page.route(/\/trpc\/[^?]*issues\.list/u, async (route) => {
    requestStarted.resolve(true);
    await listReady.promise;
    await route.continue();
  });
  await page.goto(`/issues/${first.identifier}?team=AI`);
  await expect(page.getByRole("heading", { level: 1 })).toContainText(
    first.identifier,
  );
  await requestStarted.promise;
  await page.keyboard.press("]");
  listReady.resolve(true);
  await expect(page).toHaveURL(
    new RegExp(`/issues/${second.identifier}\\?team=AI$`, "u"),
  );
});

test("a pending issue step does not navigate after leaving the issue", async ({
  page,
}) => {
  const listReady = Promise.withResolvers<boolean>();
  const requestStarted = Promise.withResolvers<boolean>();
  await page.route(/\/trpc\/[^?]*issues\.list/u, async (route) => {
    requestStarted.resolve(true);
    await listReady.promise;
    try {
      await route.continue();
    } catch {
      // Leaving the page can cancel the held request.
      return;
    }
  });
  await page.goto("/issues/AI-1?team=AI");
  await expect(page.getByRole("heading", { level: 1 })).toContainText("AI-1");
  await requestStarted.promise;
  await page.keyboard.press("]");
  await page.goto("/settings");
  listReady.resolve(true);
  await expect(page.getByRole("heading", { level: 1 })).toContainText(
    "Settings",
  );
  await expect(page).toHaveURL(/\/settings$/u);
});

// An IME's confirming Enter (Japanese, Chinese, Korean) must not act. Safari
// clears `isComposing` before that keydown, so a keydown right after
// `compositionend` counts as composing too.
test("Enter that confirms an IME conversion neither saves a title nor picks a palette result", async ({
  page,
}) => {
  await page.goto("/issues/AI-1");
  const title = page.getByLabel("Issue title", { exact: true });
  await title.click();
  await title.press("End");
  const imeEnter = (selector: string, safariOrder: boolean) =>
    page.evaluate(
      ([target, safari]) => {
        const element = globalThis.document.querySelector(target);
        if (element === null) throw new Error(`Missing ${target}`);
        if (safari) {
          element.dispatchEvent(
            new globalThis.CompositionEvent("compositionend", {
              bubbles: true,
            }),
          );
        }
        element.dispatchEvent(
          new globalThis.KeyboardEvent("keydown", {
            key: "Enter",
            bubbles: true,
            cancelable: true,
            isComposing: !safari,
          }),
        );
      },
      [selector, safariOrder] as const,
    );
  for (const safari of [false, true]) {
    await imeEnter('[aria-label="Issue title"]', safari);
    await expect(title).toBeFocused();
  }
  // A real Enter comes after the 50 ms window that follows compositionend.
  await page.waitForTimeout(100);
  await title.press("Enter");
  await expect(title).not.toBeFocused();

  await page.keyboard.press("ControlOrMeta+k");
  const search = page.getByLabel("Search issues and commands");
  await search.fill("Go to board");
  for (const safari of [false, true]) {
    await imeEnter('[aria-label="Search issues and commands"]', safari);
    await expect(page.getByRole("dialog")).toBeVisible();
    await expect(page).toHaveURL(/\/issues\/AI-1$/u);
  }
  await page.waitForTimeout(100);
  await search.press("Enter");
  await expect(page).toHaveURL(/\/board/u);
});

test("⌘ or Ctrl click on a palette issue opens it in a new tab", async ({
  page,
  context,
}) => {
  await page.goto("/issues");
  await page.keyboard.press("ControlOrMeta+k");
  await page.getByLabel("Search issues and commands").fill("reconciliaton");
  const option = page.getByRole("option", {
    name: /Investigate worker restart during reconciliation/u,
  });
  await expect(option).toHaveAttribute("href", /^\/issues\/AI-\d+$/u);
  const opened = context.waitForEvent("page");
  await option.click({ modifiers: ["ControlOrMeta"] });
  const tab = await opened;
  await tab.waitForLoadState();
  expect(new URL(tab.url()).pathname).toMatch(/^\/issues\/AI-\d+$/u);
  // The palette stays open where the reader was.
  await expect(page.getByRole("dialog")).toBeVisible();
  await tab.close();
});
