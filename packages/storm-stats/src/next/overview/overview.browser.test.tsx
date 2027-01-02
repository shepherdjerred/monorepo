import { expect, test } from "vitest";
import { page } from "vitest/browser";
import { expectAccessible } from "@shepherdjerred/storm-theme/testing/accessibility";
import { openSite } from "@shepherdjerred/storm-stats/next/testing/open-site.tsx";
import {
  OVERVIEW_EVENT_API_PATH,
  OVERVIEW_FIRSTS_API_PATH,
  OVERVIEW_LATELY_API_PATH,
  OVERVIEW_LEADERS_API_PATH,
  OVERVIEW_NOW_API_PATH,
  OVERVIEW_SPOTLIGHT_API_PATH,
  OVERVIEW_WEEK_API_PATH,
} from "@shepherdjerred/storm-stats/shared/next/overview.ts";
import * as sample from "./fixtures.ts";

const ANSWERS = {
  [OVERVIEW_NOW_API_PATH]: { body: sample.now },
  [OVERVIEW_WEEK_API_PATH]: { body: sample.week },
  [OVERVIEW_EVENT_API_PATH]: { body: sample.event },
  [OVERVIEW_SPOTLIGHT_API_PATH]: { body: sample.spotlight },
  [OVERVIEW_FIRSTS_API_PATH]: { body: sample.firsts },
  [OVERVIEW_LEADERS_API_PATH]: { body: sample.leaderBoards },
  [OVERVIEW_LATELY_API_PATH]: { body: sample.lately },
};

const region = (name: string | RegExp) =>
  page.getByRole("region", { name, exact: typeof name === "string" });

test.each([
  ["light", 1440],
  ["dark", 1440],
  ["light", 390],
  ["dark", 390],
] as const)("shows every panel in %s at %s wide", async (mode, width) => {
  await page.viewport(width, width === 390 ? 3900 : 2100);
  await openSite("/", { mode, answers: ANSWERS });
  for (const name of [
    "Sample Winter Festival",
    "Perks",
    "Towns",
    "Economy",
    "Server firsts",
    "Playtime",
    "Lately on The Storm",
    "Online now · 2 of 20",
    "Find a player",
    "Server",
  ])
    await expect.element(region(name)).toBeVisible();
  await expectAccessible();
  expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(width);
  await page.screenshot({
    path: `../../../test-results/overview-${mode}-${String(width)}.png`,
  });
});

test("one panel failing leaves the others", async () => {
  await openSite("/", {
    answers: {
      ...ANSWERS,
      [OVERVIEW_SPOTLIGHT_API_PATH]: {
        status: 500,
        body: { error: "Sample failure" },
      },
    },
  });
  await expect
    .element(page.getByText("Sample failure", { exact: false }))
    .toBeVisible();
  await expect.element(region("Server firsts")).toBeVisible();
  await expect.element(region("Online now · 2 of 20")).toBeVisible();
});

test("firsts link to the arena, and a new town names only its leader", async () => {
  await openSite("/", { answers: ANSWERS });
  await expect
    .element(page.getByRole("link", { name: "The Colosseum cleared" }))
    .toHaveAttribute("href", "/games#colosseum");
  await expect.element(region("Lately on The Storm")).toBeVisible();
  expect(document.body.textContent).toContain("leads Sampleton, a new town");
  expect(document.body.textContent).not.toContain("founded");
});

test("finding a player opens the directory with the name", async () => {
  const router = await openSite("/", { answers: ANSWERS });
  await page.getByRole("searchbox", { name: "Player name" }).fill("Sample");
  await page.getByRole("button", { name: "Go" }).click();
  await expect
    .poll(() => router.state.location.href)
    .toBe("/players?search=Sample");
});
