import { beforeEach, describe, expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import { expectAccessible } from "@shepherdjerred/storm-theme/testing/accessibility";
import type {
  DatedEvent,
  LiveEvent,
} from "@shepherdjerred/storm-stats/shared/next/events.ts";
import { openSite } from "@shepherdjerred/storm-stats/next/testing/open-site.tsx";

const PLAYER = "aaaaaaaa-0000-4000-8000-000000000001";

const vigil: DatedEvent = {
  id: "winter_vigil",
  slug: "winter-vigil",
  title: "Winter Vigil",
  theme: "winter",
  firstDay: "12-24",
  lastDay: "01-01",
  tagline: "A made-up line about the Vigil.",
  command: "vigil",
  currency: "Sample Coins",
  shopGraceDays: 2,
  about: [{ type: "list", items: ["A made-up announcement."] }],
  activities: [
    {
      id: "presents",
      name: "Lost Presents",
      kind: "hunt",
      rules: ["15 to find."],
      howTo: null,
      outOf: 15,
    },
    {
      id: "market",
      name: "Sample Market",
      kind: "shop",
      rules: ["Open it with /shop sample."],
      howTo: null,
      outOf: null,
    },
    {
      id: "lamps",
      name: "Sample Lamps",
      kind: "goal",
      rules: ["Place sample lamps."],
      howTo: "Place sample lamps.",
      outOf: null,
    },
  ],
  occurrence: {
    year: 2026,
    firstDate: "2026-12-24",
    lastDate: "2027-01-01",
    shopUntil: "2027-01-03",
  },
};

const freeze: DatedEvent = {
  ...vigil,
  id: "deep_freeze",
  slug: "deep-freeze",
  title: "Deep Freeze",
  firstDay: "01-15",
  lastDay: "01-21",
  shopGraceDays: 0,
  occurrence: {
    year: 2027,
    firstDate: "2027-01-15",
    lastDate: "2027-01-21",
    shopUntil: "2027-01-21",
  },
};

const live: LiveEvent = {
  slug: "winter-vigil",
  year: 2026,
  firstDate: "2026-12-24",
  lastDate: "2027-01-01",
  shopUntil: "2027-01-03",
  capturedAt: "2026-12-31T20:00:00.000Z",
  activities: [
    {
      id: "presents",
      total: 11,
      target: 15,
      participants: 1,
      leaders: [{ uuid: PLAYER, name: "SampleOne", skinHash: null, value: 11 }],
    },
    { id: "lamps", total: 1180, target: 1500, participants: 2, leaders: [] },
  ],
};

const running = {
  "/api/v1/events": {
    body: { today: "2026-12-31", events: [vigil, freeze], live: [live] },
  },
};

const heading = (name: string, level = 1) =>
  page.getByRole("heading", { level, name, exact: true });

function fitsTheWindow(): boolean {
  return document.documentElement.scrollWidth <= window.innerWidth;
}

beforeEach(async () => {
  await page.viewport(1280, 900);
});

describe("the events page", () => {
  test.each(["light", "dark"] as const)(
    "shows the running event and its standings (%s)",
    async (mode) => {
      await openSite("/events", { mode, answers: running });
      await expect.element(heading("Winter Vigil")).toBeVisible();
      await expect.element(page.getByText("1 day left")).toBeVisible();
      await expect.element(page.getByText("11 of 15")).toBeVisible();
      await expect.element(page.getByText("1 player")).toBeVisible();
      await expect.element(page.getByText("1,180 of 1,500")).toBeVisible();
      await expect.element(page.getByText("Place sample lamps.")).toBeVisible();
      await expect.element(page.getByText("Open until Jan 3")).toBeVisible();
      await expect
        .element(page.getByText("Deep Freeze starts in 15 days."))
        .toBeVisible();
      await expectAccessible();
    },
  );

  test("fits a phone and moves through the months", async () => {
    await page.viewport(390, 844);
    await openSite("/events", { answers: running });
    await expect.element(heading("December 2026", 2)).toBeVisible();
    expect(fitsTheWindow()).toBe(true);
    await page.getByRole("link", { name: "Next month" }).click();
    await expect.element(heading("January 2027", 2)).toBeVisible();
    await page.getByRole("link", { name: "Previous month" }).click();
    await expect.element(heading("December 2026", 2)).toBeVisible();
    await expectAccessible();
  });

  test("keeps a calendar bar's name readable under the pointer", async () => {
    await page.viewport(1440, 900);
    await openSite("/events", { answers: running });
    await expect.element(heading("December 2026", 2)).toBeVisible();
    const bar = document.querySelector<HTMLElement>(
      'a.eventBar[data-starts="true"]',
    );
    if (bar === null) throw new TypeError("no calendar bar");
    const before = getComputedStyle(bar).color;
    await userEvent.hover(bar);
    await expect.poll(() => bar.matches(":hover")).toBe(true);
    expect(getComputedStyle(bar).color).toBe(before);
  });

  test("doesn't call an ended event with an open shop running", async () => {
    await openSite("/events", {
      answers: {
        "/api/v1/events": {
          body: {
            today: "2027-01-02",
            events: [
              freeze,
              {
                ...vigil,
                occurrence: {
                  year: 2027,
                  firstDate: "2027-12-24",
                  lastDate: "2028-01-01",
                  shopUntil: "2028-01-03",
                },
              },
            ],
            live: [live],
          },
        },
      },
    });
    await expect
      .element(
        page.getByRole("region", {
          name: "Winter Vigil, ended, shop still open",
        }),
      )
      .toBeVisible();
    await expect
      .element(page.getByText("Ended. Shop open until Jan 3"))
      .toBeVisible();
    await expect
      .element(page.getByRole("region", { name: "Winter Vigil, on now" }))
      .not.toBeInTheDocument();
  });

  test("says when the next event is one day away", async () => {
    await openSite("/events?month=2027-02", {
      answers: {
        "/api/v1/events": {
          body: { today: "2027-01-14", events: [freeze], live: [] },
        },
      },
    });
    await expect
      .element(
        page.getByText(
          "No event is on right now. Deep Freeze starts in 1 day.",
        ),
      )
      .toBeVisible();
    await expect
      .element(
        page.getByText(
          "No events this month. The next one is Deep Freeze, January 15–21.",
        ),
      )
      .toBeVisible();
    await expectAccessible();
  });
});

describe("an event's page", () => {
  test("shows what to do and where it stands", async () => {
    await page.viewport(390, 844);
    await openSite("/events/winter-vigil/2026", {
      mode: "dark",
      answers: {
        "/api/v1/events/winter-vigil/2026": {
          body: { today: "2026-12-31", event: vigil, live },
        },
      },
    });
    await expect.element(heading("Winter Vigil")).toBeVisible();
    await expect.element(page.getByText("11 of 15")).toBeVisible();
    await expect
      .element(page.getByText("A made-up announcement."))
      .toBeVisible();
    await expect.element(heading("The announcement", 2)).toBeVisible();
    await expect
      .element(page.getByText("December 24, 2026 to January 1, 2027"))
      .toBeVisible();
    expect(fitsTheWindow()).toBe(true);
    await expectAccessible();
  });

  test("points a past year at the next one", async () => {
    await openSite("/events/deep-freeze/2026", {
      answers: {
        "/api/v1/events/deep-freeze": {
          body: { today: "2026-12-31", event: freeze, live: null },
        },
      },
    });
    await expect
      .element(page.getByRole("link", { name: "See Deep Freeze 2027" }))
      .toHaveAttribute("href", "/events/deep-freeze/2027");
    await expectAccessible();
  });
});
