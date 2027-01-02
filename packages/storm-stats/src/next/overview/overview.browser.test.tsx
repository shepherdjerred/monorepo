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
import { HIGHLIGHTS_API_PATH } from "@shepherdjerred/storm-stats/shared/next/overview-highlights.ts";
import * as sample from "./fixtures.ts";
import { eventScenery } from "@shepherdjerred/storm-stats/next/events/event-art.ts";
import { MAP_PICTURES_API_PATH } from "@shepherdjerred/storm-stats/shared/map-pictures.ts";
import { pictureOf } from "@shepherdjerred/storm-stats/next/maps/fixtures.ts";

const ANSWERS = {
  [HIGHLIGHTS_API_PATH]: { body: sample.highlights },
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
    "Highlights",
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

const overviewHeading = () =>
  page.getByRole("heading", { level: 1, name: "Overview" });

const height = () =>
  document.querySelector(".overviewHighlights")?.getBoundingClientRect().height;

/** How far the second slide is from resting in view. */
function slideOffset(): number {
  const track = document.querySelector(".stormCarouselTrack");
  const slide = track?.children[1];
  if (track === null || slide === undefined) return Infinity;
  return Math.abs(
    slide.getBoundingClientRect().left - track.getBoundingClientRect().left,
  );
}

test("the carousel moves by its buttons without moving the page", async () => {
  await page.viewport(1440, 900);
  await openSite("/", { mode: "dark", answers: ANSWERS });
  await expect.element(region("Highlights")).toBeVisible();
  const before = height();
  await page.getByRole("button", { name: "Next slide" }).click();
  await expect
    .element(page.getByRole("button", { name: /^2: Sample_Alex/u }))
    .toHaveAttribute("aria-current", "true");
  await expect
    .element(page.getByRole("link", { name: "Storm Shards" }))
    .toBeVisible();
  expect(height()).toBe(before);
  await expect.poll(slideOffset).toBeLessThan(1);
  await page.screenshot({
    path: "../../../test-results/overview-second-slide.png",
  });
  // The slides carry the title, so the heading is only for screen readers.
  expect(
    document.querySelector("h1")?.classList.contains("stormVisuallyHidden"),
  ).toBe(true);
});

test("a week that can't be read says so beside the highlights", async () => {
  await openSite("/", {
    answers: {
      ...ANSWERS,
      [OVERVIEW_WEEK_API_PATH]: {
        status: 500,
        body: { error: "Sample failure" },
      },
    },
  });
  await expect.element(region("Highlights")).toBeVisible();
  await expect
    .element(page.getByText("Sample failure", { exact: false }))
    .toBeVisible();
});

test("without highlights the page keeps its title and weekly numbers", async () => {
  await openSite("/", {
    answers: {
      ...ANSWERS,
      [HIGHLIGHTS_API_PATH]: { body: { highlights: [] } },
    },
  });
  await expect.element(overviewHeading()).toBeVisible();
  await expect.element(region("The last 7 days")).toBeVisible();
  expect(region("Highlights").query()).toBeNull();
  await expectAccessible();
});

test("with every read missing the page still has its heading", async () => {
  await openSite("/");
  await expect.element(overviewHeading()).toBeVisible();
  await expect.element(region("Find a player")).toBeVisible();
  await expectAccessible();
});

const slidePictures = () =>
  [...document.querySelectorAll(".stormSlide")].map((slide) =>
    slide.querySelector("img")?.getAttribute("src"),
  );

test("every slide has a picture, with or without one from above", async () => {
  await openSite("/", { answers: ANSWERS });
  await expect.element(region("Highlights")).toBeVisible();
  const count = sample.highlights.highlights.length;
  await expect.poll(() => slidePictures().filter(Boolean).length).toBe(count);
});

test("a slide with no world follows the chosen theme", async () => {
  await openSite("/", { answers: ANSWERS });
  await expect.element(region("Highlights")).toBeVisible();
  // What storm-theme does when someone picks a theme.
  document.documentElement.dataset["stormTheme"] = "winter";
  await expect.poll(slidePictures).toContain(eventScenery("winter", "desktop"));
  document.documentElement.dataset["stormTheme"] = "spring";
  await expect.poll(slidePictures).toContain(eventScenery("spring", "desktop"));
});

test("a town's slide shows the town once it has a picture", async () => {
  const picture = pictureOf("town-1", "Exampleton");
  await openSite("/", {
    answers: {
      ...ANSWERS,
      [MAP_PICTURES_API_PATH]: { body: { pictures: [picture] } },
    },
  });
  await expect.poll(slidePictures).toContain(picture.url);
});

test("a forge's slide shows the item where a head would be", async () => {
  await openSite("/", { answers: ANSWERS });
  await expect.element(region("Highlights")).toBeVisible();
  expect(
    document.querySelectorAll(".stormSlide .stormSlot .itemsIcon"),
  ).toHaveLength(1);
});
