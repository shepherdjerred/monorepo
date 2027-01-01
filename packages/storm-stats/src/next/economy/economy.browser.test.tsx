import { expect, test } from "vitest";
import { page } from "vitest/browser";
import { expectAccessible } from "@shepherdjerred/storm-theme/testing/accessibility";
import { openSite } from "@shepherdjerred/storm-stats/next/testing/open-site.tsx";
import {
  ECONOMY_FLOWS_API_PATH,
  ECONOMY_MARKET_API_PATH,
  ECONOMY_WEALTH_API_PATH,
} from "@shepherdjerred/storm-stats/shared/next/economy.ts";
import { ECONOMY_SHOPS_API_PATH } from "@shepherdjerred/storm-stats/shared/next/economy/shops.ts";
import { flows, market, shops, wealth } from "./fixtures.ts";

const ANSWERS = {
  [ECONOMY_FLOWS_API_PATH]: { body: flows },
  [ECONOMY_WEALTH_API_PATH]: { body: wealth },
  [ECONOMY_MARKET_API_PATH]: { body: market },
  [ECONOMY_SHOPS_API_PATH]: { body: shops },
};

const region = (name: string | RegExp) => page.getByRole("region", { name });

test("shows every section, keeps the filters in the address, and passes axe", async () => {
  const router = await openSite("/economy", { answers: ANSWERS });
  await expect
    .element(page.getByText("crystals held by players"))
    .toBeVisible();
  await expect
    .element(page.getByText("Kept by players").first())
    .toBeInTheDocument();
  await expect.element(region("Prices over time")).toBeVisible();
  await expect.element(region("Who holds them")).toBeVisible();
  await expect.element(region(/^Market/u)).toBeVisible();
  await expectAccessible();

  await page.getByRole("combobox", { name: "Dates" }).selectOptions("7");
  await expect.poll(() => router.state.location.href).toBe("/economy?range=7");
  await page.getByRole("combobox", { name: "Source" }).selectOptions("other");
  await expect
    .poll(() => router.state.location.href)
    .toBe("/economy?range=7&source=other");
  await expect.element(page.getByText("Teleports").first()).toBeInTheDocument();

  await page.getByRole("button", { name: "Show all 10 items" }).click();
  await expect
    .element(page.getByRole("link", { name: "Saddle" }))
    .toBeVisible();
});

test("a section's address shows that section alone, at phone width", async () => {
  await page.viewport(390, 844);
  await openSite("/economy#holders", { answers: ANSWERS });
  await expect.element(region("Who holds them")).toBeVisible();
  expect(region(/^Market/u).query()).toBeNull();
  expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(390);
  await expectAccessible();
});

test("on a phone the item table needs no sideways scrolling", async () => {
  await page.viewport(390, 844);
  await openSite("/economy#market", { answers: ANSWERS });
  await expect
    .element(page.getByRole("columnheader", { name: "Crystals" }))
    .toBeVisible();
  const scroller = document.querySelector(".stormTableScroll");
  expect(scroller?.scrollWidth).toBeLessThanOrEqual(scroller?.clientWidth ?? 0);
  await expect
    .element(page.getByText("17 bought, 1 sold, 80 items"))
    .toBeVisible();
  await expectAccessible();
});

test("panels without data are left out", async () => {
  await openSite("/economy", {
    answers: {
      [ECONOMY_FLOWS_API_PATH]: { body: { days: null, flows: [] } },
      [ECONOMY_WEALTH_API_PATH]: {
        body: { ...wealth, held: 0 },
      },
      [ECONOMY_MARKET_API_PATH]: {
        body: { ...market, chestShops: null, trades: 0, prices: [] },
      },
    },
  });
  await expect.element(page.getByText("shop trades in 30 days")).toBeVisible();
  expect(region("Who holds them").query()).toBeNull();
  expect(region(/^Market/u).query()).toBeNull();
  expect(page.getByText("chest shops opened since 2026").query()).toBeNull();
});

test("shops show prices and stock, and no buyer", async () => {
  await page.viewport(390, 844);
  await openSite("/economy#market", { answers: ANSWERS });
  await expect
    .element(region("Busiest shops, last 30 days"))
    .toMatchTextContent(/Bread.*Sampleton.*9 trades.*90 crystals/u);
  const listed = region("Shops open now");
  await expect
    .element(listed)
    .toMatchTextContent(/Buy 16 for 12Sell 16 for 4none in stock/u);
  await page.getByRole("button", { name: "Show all 12 shops" }).click();
  await expect.element(listed).toMatchTextContent(/Buy 16 for 23/u);
  expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(390);
  await expectAccessible();
});
