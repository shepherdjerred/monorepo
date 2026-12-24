import { expect, test } from "@playwright/test";

import {
  gotoLoadedPage,
  horizontalOverflow,
  PHONE,
  violations,
} from "./helpers.ts";

const LENSES = [
  { tab: "Overview", path: "/llm" },
  { tab: "Traces", path: "/llm/traces" },
  { tab: "Spend", path: "/llm/spend" },
  { tab: "Keys & Routing", path: "/llm/policies" },
  { tab: "Models", path: "/llm/models" },
  { tab: "Fleet", path: "/llm/fleet" },
] as const;

const INSPECTORS = [
  "/llm/traces?selected=session:sess-codex-karpathy-0022",
  "/llm/spend?selected=credit:xai",
  "/llm/policies?selected=alias:smart",
  "/llm/models?selected=model:gpt-5.4",
  "/llm/fleet?selected=host:macbook",
] as const;

const WIDE = { width: 1440, height: 900 };

for (const colorScheme of ["light", "dark"] as const) {
  for (const viewport of [WIDE, PHONE]) {
    for (const path of [...LENSES.map((lens) => lens.path), ...INSPECTORS]) {
      test(`${path} fits and has zero axe violations at ${String(viewport.width)}px in ${colorScheme} mode`, async ({
        page,
      }) => {
        await page.emulateMedia({ colorScheme });
        await page.setViewportSize(viewport);
        await gotoLoadedPage(page, path);
        expect(await horizontalOverflow(page)).toEqual({
          document: 0,
          main: 0,
        });
        expect(await violations(page)).toEqual([]);
      });
    }
  }
}

test("the tabs open every lens and keep the filters", async ({ page }) => {
  await page.setViewportSize(WIDE);
  await gotoLoadedPage(page, "/llm?provider=anthropic&range=30d");
  for (const { tab, path } of LENSES.slice(1)) {
    const link = page.locator("main").getByRole("link", {
      name: tab,
      exact: true,
    });
    await link.click();
    await expect(page).toHaveURL(
      (url) =>
        url.pathname === path &&
        url.searchParams.get("provider") === "anthropic" &&
        url.searchParams.get("range") === "30d",
    );
    await expect(link).toHaveAttribute("aria-current", "page");
  }
});

test("a selected host opens beside the table, and closing it clears the URL", async ({
  page,
}) => {
  await page.setViewportSize(WIDE);
  await gotoLoadedPage(page, "/llm/fleet?selected=host:macbook");
  await expect(page.getByText("Quota windows read here")).toBeVisible();
  await page.getByRole("button", { name: /^Close/u }).press("Escape");
  await expect(page).toHaveURL(/\/llm\/fleet$/u);
  await expect(page.getByText("Quota windows read here")).toHaveCount(0);
});
