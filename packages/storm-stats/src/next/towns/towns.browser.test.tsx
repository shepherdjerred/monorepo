import { expect, test } from "vitest";
import { page } from "vitest/browser";
import { expectAccessible } from "@shepherdjerred/storm-theme/testing/accessibility";
import { openSite } from "@shepherdjerred/storm-stats/next/testing/open-site.tsx";
import { COVERAGE_API_PATH } from "@shepherdjerred/storm-stats/shared/next/coverage.ts";
import {
  TOWNS_API_PATH,
  townApiAddress,
} from "@shepherdjerred/storm-stats/shared/next/towns.ts";
import { MAP_PICTURES_API_PATH } from "@shepherdjerred/storm-stats/shared/map-pictures.ts";
import { pictureOf } from "@shepherdjerred/storm-stats/next/maps/fixtures.ts";
import { ODD_NAME, town, towns } from "./fixtures.ts";

const LIST = {
  [TOWNS_API_PATH]: { body: towns },
  [COVERAGE_API_PATH]: {
    body: { countedSince: { town_visits: "2026-11-24T18:00:00.000Z" } },
  },
};
const detail = (name: string, body: unknown) => ({
  ...LIST,
  [townApiAddress(name)]: { body },
});

const region = (name: string | RegExp) => page.getByRole("region", { name });
const table = () => page.getByRole("table", { name: "Towns and camps" });
const headers = () =>
  table()
    .getByRole("columnheader")
    .elements()
    .map((element) => element.textContent);

test("lists towns, keeps the filters in the address, and passes axe", async () => {
  await page.viewport(1280, 900);
  const router = await openSite("/towns", { answers: LIST });
  await expect.element(region("Who holds the land")).toBeVisible();
  await expect.element(region("Started each week")).toBeVisible();
  await expect.element(region("Creative plots")).toBeVisible();
  await expect
    .element(region("Most visited last week").getByText("14 visitors"))
    .toBeVisible();
  await expect
    .element(table().getByRole("link", { name: "Exampleton" }))
    .toBeVisible();
  // A name is text, never markup, and is encoded in its link.
  await expect
    .element(table().getByRole("link", { name: ODD_NAME }))
    .toHaveAttribute("href", `/towns/${encodeURIComponent(ODD_NAME)}`);
  // The LiveMap link opens on the middle of the town's land.
  await expect
    .element(table().getByRole("link", { name: "LiveMap: Exampleton" }))
    .toHaveAttribute(
      "href",
      "https://livemap.ts-mc.net/#frontier:100:64:-50:250:0:0:0:0:perspective",
    );
  await expectAccessible();

  await page.getByRole("combobox", { name: "Show" }).selectOptions("camps");
  await expect.poll(() => router.state.location.href).toBe("/towns?show=camps");
  await page.getByRole("button", { name: "Show all 17" }).click();
  await expect
    .element(table().getByRole("link", { name: "Camper_17" }))
    .toBeVisible();
  await table().getByRole("button", { name: "Name" }).click();
  await expect
    .poll(() => router.state.location.href)
    .toBe("/towns?show=camps&sort=name");
});

test("an address naming the plots opens at them", async () => {
  await page.viewport(390, 844);
  await openSite("/towns#plots", { answers: LIST });
  await expect.element(region("Creative plots")).toBeInViewport();
});

test("on a phone the table keeps the name and what it is sorted by", async () => {
  await page.viewport(390, 844);
  await openSite("/towns?sort=crystals", { answers: LIST });
  await expect.element(table()).toBeVisible();
  expect(headers().filter(Boolean)).toContain("Crystals");
  await expect
    .element(table().getByRole("columnheader", { name: "Owner" }))
    .not.toBeInTheDocument();
  await expect
    .element(table().getByRole("link", { name: "Open in LiveMap: Exampleton" }))
    .toBeVisible();
  expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(390);
  const scroller = document.querySelector(".stormTableScroll");
  expect(scroller?.scrollWidth).toBeLessThanOrEqual(scroller?.clientWidth ?? 0);
  await expectAccessible();
});

test("a town with an odd name opens at its own address", async () => {
  await openSite(`/towns/${encodeURIComponent(ODD_NAME)}`, {
    answers: detail(ODD_NAME, { town: { ...town.town, name: ODD_NAME } }),
  });
  await expect
    .element(page.getByRole("heading", { level: 1, name: ODD_NAME }))
    .toBeVisible();
  await expect.element(region("Members")).toBeVisible();
});

test("a town's page fits a phone and passes axe", async () => {
  await page.viewport(390, 844);
  await openSite("/towns/Exampleton", {
    answers: detail("Exampleton", town),
  });
  await expect.element(region("Members")).toBeVisible();
  await expect.element(region("What this town is best at")).toBeVisible();
  await expect.element(region("Neighbours")).toBeVisible();
  const visits = region("Visitors each week");
  await expect.element(visits.getByText("fewer than 5 visitors")).toBeVisible();
  await expect
    .poll(() => visits.element().textContent)
    .toContain("Counted since Nov 24, 2026");
  await expect
    .element(page.getByRole("link", { name: "Open in LiveMap: Exampleton" }))
    .toBeVisible();
  await expect
    .element(page.getByText("chunks claimed, 1st of 10 towns"))
    .toBeVisible();
  await expect.element(page.getByText(/4 members not listed/u)).toBeVisible();
  expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(390);
  await expectAccessible();
});

test("an unknown or renamed town says so", async () => {
  await openSite("/towns/Atlantis", {
    answers: detail("Atlantis", { town: null }),
  });
  await expect
    .element(page.getByText(/no town or camp called Atlantis/u))
    .toBeVisible();
  await expect
    .element(page.getByRole("link", { name: "All towns" }).first())
    .toBeVisible();
  await expectAccessible();
});

const PICTURES = {
  [MAP_PICTURES_API_PATH]: {
    body: {
      pictures: [
        pictureOf("world-frontier", "frontier"),
        pictureOf("town-00000000-0000-4000-8000-000000000001", "Exampleton"),
      ],
    },
  },
};

test.each([
  ["light", 1440],
  ["dark", 390],
] as const)(
  "shows the map, the town cards and a town's close-up, in %s at %s",
  async (mode, width) => {
    await page.viewport(width, 900);
    const router = await openSite("/towns", {
      mode,
      answers: { ...detail("Exampleton", town), ...PICTURES },
    });
    await expect.element(region("Where people live")).toBeVisible();
    const card = region("Towns from above").getByRole("link", {
      name: /^Exampleton/u,
    });
    await expectAccessible();
    expect(document.documentElement.scrollWidth).toBe(window.innerWidth);
    await card.click();
    expect(router.state.location.pathname).toBe("/towns/Exampleton");
    await expect
      .element(
        page.getByRole("img", {
          name: "Exampleton from above, with its land outlined",
        }),
      )
      .toBeInTheDocument();
    await expectAccessible();
  },
);

test("without pictures there is no map and no card", async () => {
  await openSite("/towns", { answers: LIST });
  await expect.element(region("Who holds the land")).toBeVisible();
  await expect.element(region("Where people live")).not.toBeInTheDocument();
  await expect.element(region("Towns from above")).not.toBeInTheDocument();
});
