import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { expectAccessible } from "@shepherdjerred/storm-theme/testing/accessibility";
import { requireElement } from "@shepherdjerred/storm-stats/web/start-page.ts";
import {
  MODERATOR,
  PAUSED,
  STAFF,
  openSite,
  type SiteAnswers,
} from "@shepherdjerred/storm-stats/next/testing/open-site.tsx";

const PHONE: [number, number] = [375, 800];
const DESKTOP: [number, number] = [1280, 900];

/** Every page's address, its heading and its link in the section bar, if any. */
const PAGES = [
  ["/", "Overview", "Overview"],
  ["/events", "Events", "On now"],
  ["/events/deep-freeze/2026", "Deep freeze 2026", null],
  ["/perks", "Perks", "Perks"],
  ["/perks/mining", "Mining", "Perks"],
  ["/towns", "Towns", "Towns"],
  ["/towns/Example%20Town", "Example Town", "Towns"],
  ["/economy", "Economy", "Economy"],
  ["/items", "Item prices", "Economy"],
  ["/items/oak_log", "Oak log", "Economy"],
  ["/players", "Players", "Players"],
  ["/player/Sample", "Sample", "Players"],
  ["/leaderboards", "Leaderboards", "Leaderboards"],
  ["/adventure", "Adventure", "Adventure"],
  ["/worlds", "Worlds", "Worlds"],
  ["/worlds/creative", "Creative", "Worlds"],
  ["/games", "Games", "Games"],
  ["/server", "Server and trends", "Server and trends"],
] as const;

const heading = (name: string) =>
  page.getByRole("heading", { level: 1, name, exact: true });
const sectionBar = (name = "Stats") =>
  page.getByRole("navigation", { name, exact: true });
const siteTabs = () =>
  page.getByRole("navigation", { name: "The Storm", exact: true });

const box = (selector: string) =>
  requireElement(selector).getBoundingClientRect();

function currentLinks(container: string): string[] {
  return [
    ...document.querySelectorAll(`${container} a[aria-current="page"]`),
  ].map((link) => link.textContent.trim());
}

let consoleError = vi.spyOn(console, "error");

beforeEach(async () => {
  consoleError = vi.spyOn(console, "error");
  await page.viewport(...DESKTOP);
});

afterEach(() => {
  // React reports invalid markup and missing keys here.
  expect(consoleError).not.toHaveBeenCalled();
  consoleError.mockRestore();
});

describe("pages", () => {
  test.each(PAGES)("%s opens and passes axe", async (address, name, tab) => {
    await openSite(address);
    await expect.element(heading(name)).toBeVisible();
    expect(currentLinks(".stormSiteNav")).toEqual([
      address.startsWith("/events") ? "Events" : "Stats",
    ]);
    expect(currentLinks(".statsSectionBar")).toEqual(tab === null ? [] : [tab]);
    await expectAccessible();
  });

  test.each([
    ["light", DESKTOP],
    ["light", PHONE],
    ["dark", DESKTOP],
    ["dark", PHONE],
  ] as const)(
    "the frame fits and passes axe in %s at %s",
    async (mode, size) => {
      await page.viewport(...size);
      await openSite("/adventure#shards", { mode, answers: { ...STAFF } });
      await expect.element(heading("Adventure")).toBeVisible();
      await expectAccessible();
      expect(document.documentElement.scrollWidth).toBe(size[0]);
    },
  );

  test("an unknown address and an unknown perk are not pages", async () => {
    for (const address of ["/nothing-here", "/perks/unknown"]) {
      await openSite(address);
      await expect.element(heading("Page Not Found")).toBeVisible();
      expect(document.title).toBe("Page Not Found | The Storm");
    }
    await expectAccessible();
  });
});

describe("navigation", () => {
  test("a link opens its page in place and moves the title and focus", async () => {
    await openSite("/");
    await sectionBar().getByRole("link", { name: "Perks" }).click();
    await expect.element(heading("Perks")).toBeVisible();
    expect(document.title).toBe("Perks | The Storm");
    expect(document.activeElement?.id).toBe("storm-content");
    expect(currentLinks(".statsSectionBar")).toEqual(["Perks"]);
    expect(currentLinks(".stormSiteNav")).toEqual(["Stats"]);
  });

  test("the Events tab has its own section bar", async () => {
    await openSite("/perks");
    await siteTabs().getByRole("link", { name: "Events" }).click();
    await expect.element(heading("Events")).toBeVisible();
    expect(currentLinks(".stormSiteNav")).toEqual(["Events"]);
    await sectionBar("Events").getByRole("link", { name: "Calendar" }).click();
    await vi.waitFor(() => {
      expect(currentLinks(".statsSectionBar")).toEqual(["Calendar"]);
    });
  });

  test("the side list starts level with the title, and follows it on a phone", async () => {
    await openSite("/adventure");
    await expect.element(heading("Adventure")).toBeVisible();
    expect(box(".statsSideNav").top).toBe(box(".statsPageHeader").top);
    expect(box(".statsPageHeader").width).toBe(box(".statsSideContent").width);
    // The content follows the title, however long the list is.
    expect(box(".statsSideContent").top - box(".statsPageHeader").bottom).toBe(
      16,
    );
    expect(box(".statsSideNav").left - box(".statsPageHeader").right).toBe(12);
    await page.viewport(...PHONE);
    expect(box(".statsSideNav").top).toBeGreaterThan(
      box(".statsPageHeader").bottom,
    );
    expect(box(".statsSideContent").top).toBeGreaterThan(
      box(".statsSideNav").bottom,
    );
  });

  test.each([
    [DESKTOP, 28],
    [PHONE, 44],
  ] as const)(
    "the current row is bold and filled at %s",
    async (size, height) => {
      await page.viewport(...size);
      await openSite("/adventure#shards");
      await expect.element(heading("Adventure")).toBeVisible();
      const look = (selector: string) => {
        const row = requireElement(`.statsSideNav a${selector}`);
        const { backgroundColor, fontWeight } = getComputedStyle(row);
        expect(row.getBoundingClientRect().height).toBe(height);
        return { backgroundColor, fontWeight };
      };
      const current = look("[aria-current]");
      const other = look(":not([aria-current])");
      expect([current.fontWeight, other.fontWeight]).toEqual(["700", "400"]);
      expect(current.backgroundColor).not.toBe(other.backgroundColor);
    },
  );

  test("a side link opens one section and keeps the scroll position", async () => {
    await page.viewport(1280, 400);
    const router = await openSite("/adventure");
    await expect.element(heading("Adventure")).toBeVisible();
    scrollTo(0, 80);
    await page.getByRole("link", { name: "Storm Shards" }).click();
    await expect
      .element(page.getByRole("heading", { name: "Storm Shards" }))
      .toBeVisible();
    expect(router.state.location.href).toBe("/adventure#shards");
    expect(scrollY).toBe(80);
    expect(currentLinks(".statsSideNav")).toEqual(["Storm Shards"]);
  });

  test("the phone menu lists the pages and closes on a choice", async () => {
    await page.viewport(...PHONE);
    await openSite("/");
    await expect.element(heading("Overview")).toBeVisible();
    await page.getByRole("button", { name: "Open navigation" }).click();
    const menu = page.getByRole("dialog");
    await expectAccessible();
    await menu.getByRole("link", { name: "Worlds" }).click();
    await expect.element(heading("Worlds")).toBeVisible();
    await expect.element(menu).not.toBeInTheDocument();
    await vi.waitFor(() => {
      expect(document.activeElement?.id).toBe("storm-content");
    });
  });

  test("the keyboard reaches a page's first link after the skip link", async () => {
    await openSite("/adventure");
    await expect.element(heading("Adventure")).toBeVisible();
    await userEvent.tab();
    await expect
      .element(page.getByRole("link", { name: "Skip to content" }))
      .toHaveFocus();
  });
});

describe("old links inside the site", () => {
  test.each([
    ["/activity", "/server#activity", "Server and trends"],
    ["/economy?tab=towns", "/towns", "Towns"],
    [
      "/minigames?tab=rwf&match=12",
      "/games?match=12#search-and-destroy",
      "Search and Destroy",
    ],
    ["/player/Sample?tab=combat", "/player/Sample#fighting", "Sample"],
    ["/server?window=7d", "/server?window=7d#health", "Server and trends"],
  ])("%s opens %s", async (from, to, name) => {
    const router = await openSite(from);
    await expect.element(heading(name)).toBeVisible();
    expect(router.state.location.href).toBe(to);
  });
});

describe("viewers", () => {
  test("a public visitor sees no staff links", async () => {
    await openSite("/");
    await expect.element(heading("Overview")).toBeVisible();
    expect(document.querySelector('a[href^="/staff/"]')).toBeNull();
    expect(document.querySelector('a[href="/moderation"]')).toBeNull();
  });

  test("staff and moderators get theirs, in the bar and the menu", async () => {
    await openSite("/", { answers: { ...STAFF, ...MODERATOR } });
    await expect
      .element(sectionBar().getByRole("link", { name: "Moderation" }))
      .toBeVisible();
    for (const place of [".statsSectionBar", ".stormSiteDrawer"])
      expect(
        [
          ...document.querySelectorAll(
            `${place} :is(a[href^="/staff/"], a[href="/moderation"])`,
          ),
        ].map((link) => link.textContent),
      ).toEqual(["Network", "Joins and bounces", "Player query", "Moderation"]);
    await expectAccessible();
  });

  test("paused stats say so instead of opening a page", async () => {
    await openSite("/perks", { answers: { ...PAUSED } });
    await expect.element(heading("Stats are paused")).toBeVisible();
    await expectAccessible();
  });

  test("a failed load offers another try", async () => {
    const answers: SiteAnswers = {
      "/api/v1/viewer": { status: 500, body: { error: "Sample failure" } },
    };
    await openSite("/perks", { answers });
    await expect
      .element(page.getByText("Sample failure", { exact: false }))
      .toBeVisible();
    await expectAccessible();
    Object.assign(answers, STAFF);
    await page.getByRole("button", { name: "Try again" }).click();
    await expect.element(heading("Perks")).toBeVisible();
  });
});
