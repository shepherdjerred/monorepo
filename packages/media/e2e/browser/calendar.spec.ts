import { expect, type Page, type Route } from "@playwright/test";
import {
  dayLabel,
  localToday,
  monthLabel,
  monthOf,
  shiftMonth,
} from "#client/calendar/dates.ts";
import { CalendarPageSchema } from "#shared/household/calendar.ts";
import {
  BINGE_DROP_DAY,
  BUSY_DAY,
} from "#testing/fixture-api/fixtures/calendar-seeds.ts";
import {
  address,
  inScenario,
  openAs,
  horizontalOverflow,
  settle,
  test,
  violationDetails,
} from "./support.ts";

/*
 * The calendar: a month as an agenda or a month grid, its filters and
 * navigation in the address, the whole range read by following the cursor,
 * and dates that stay on their day wherever the viewer is. Runs at both
 * viewports; what only a wide or only a narrow screen shows is in
 * `calendar.desktop.spec.ts` and `calendar.phone.spec.ts`.
 */

const LOCALE = "en-US";
const TODAY = localToday();
const THIS_MONTH = monthOf(TODAY);
const NEXT_MONTH = shiftMonth(THIS_MONTH, 1);
const BUSY = `${THIS_MONTH}-${String(BUSY_DAY).padStart(2, "0")}`;
const BINGE = `${THIS_MONTH}-${String(BINGE_DROP_DAY).padStart(2, "0")}`;
const CALENDAR_READS = /\/api\/v1\/calendar\?/u;

const monthHeading = (page: Page, month: string) =>
  page.getByRole("heading", { level: 2, name: monthLabel(month, LOCALE) });
/** A day's group in the agenda; today's is also named "Today". */
const agendaDay = (page: Page, date: string) =>
  page.getByRole("region", {
    name: new RegExp(`^${dayLabel(date, LOCALE)}( Today)?$`, "u"),
  });

for (const persona of ["member", "owner"] as const) {
  test.describe(`as the ${persona}`, () => {
    test("the agenda lists the month's days, binge drops, pills, and separates TBA into its tab", async ({
      page,
    }) => {
      await openAs(page, persona, "/calendar?view=agenda");
      await settle(page);
      await expect(monthHeading(page, THIS_MONTH)).toBeVisible();

      // Several upcoming non-owned releases on one day share that day's group.
      const busy = agendaDay(page, BUSY);
      const rows = busy.getByRole("listitem");
      await expect(rows).toHaveCount(4);
      await expect(rows.getByRole("link")).toHaveText([
        "Anora",
        "Arrival",
        "Oppenheimer",
        "The Social Network",
      ]);
      for (const link of await rows.getByRole("link").all()) {
        await expect(link).toHaveAttribute("href", /^\/media\/[\da-f-]+$/u);
      }
      await expect(rows.nth(0)).toContainText("Theatrical");
      await expect(rows.nth(0)).toContainText("Requested");
      await expect(rows.nth(1)).toContainText("Disc");
      await expect(rows.nth(1)).toContainText("Downloading");
      await expect(rows.nth(2)).toContainText("Digital");
      await expect(rows.nth(3)).toContainText("Monitoring");
      const poster = rows.nth(0).locator("img");
      await expect(poster).toHaveAttribute("loading", "lazy");
      await expect(poster).toHaveAttribute(
        "srcset",
        /\/api\/v1\/artwork\/w185\//u,
      );

      const binge = agendaDay(page, BINGE);
      await expect(binge).toContainText("The Bear");
      await expect(binge).toContainText("Season 5 (Episodes 1–8)");
      await expect(binge).toContainText("Season Drop");
      await binge.getByText("Show 8 episodes").click();
      await expect(binge).toContainText("Opening Night");
      await expect(binge).toContainText("Morning Shift");
      await expect(agendaDay(page, TODAY)).toContainText("Today");
      await expect(page.locator("#main")).not.toContainText("The Holdovers");
      await page
        .getByRole("link", { name: /^TBA, 2 unannounced releases$/u })
        .click();
      await expect(
        page.getByRole("heading", { level: 2, name: "To be announced" }),
      ).toBeVisible();
      await expect(
        page
          .getByRole("list", { name: "Releases with no date yet" })
          .getByRole("link"),
      ).toHaveText(["Anatomy of a Fall", "The Holdovers"]);
      await expect(page.locator("#main")).not.toContainText(
        /wanted|quarantined|importing|unknown/iu,
      );
      expect(await horizontalOverflow(page)).toBe(0);
      expect(await violationDetails(page)).toEqual([]);
    });

    test("the month grid names each day and what is on it, and marks today", async ({
      page,
    }) => {
      await openAs(page, persona, "/calendar?view=month");
      await settle(page);
      const grid = page.getByRole("grid", {
        name: monthLabel(THIS_MONTH, LOCALE),
      });
      await expect(grid.getByRole("columnheader")).toHaveCount(7);
      expect((await grid.getByRole("gridcell").count()) % 7).toBe(0);
      await expect(
        grid.getByRole("gridcell", {
          name: `${dayLabel(BUSY, LOCALE)}${BUSY === TODAY ? ", today" : ""}, 4 releases`,
        }),
      ).toHaveAttribute("data-date", BUSY);
      const today = grid.locator('[aria-current="date"]');
      await expect(today).toHaveCount(1);
      await expect(today).toHaveAttribute("data-date", TODAY);
      expect(await horizontalOverflow(page)).toBe(0);
      expect(await violationDetails(page)).toEqual([]);
    });
  });
}

test("the filters and owned toggle live in the address and survive a reload", async ({
  page,
}) => {
  await openAs(page, "member", "/calendar?view=agenda");
  await settle(page);
  await page.getByRole("link", { name: "Movies", exact: true }).click();
  await expect
    .poll(() => address(page))
    .toBe("/calendar?kind=movie&view=agenda");
  await expect(agendaDay(page, BUSY).getByRole("link")).toHaveText([
    "Anora",
    "Arrival",
    "Oppenheimer",
    "The Social Network",
  ]);

  await page.getByRole("switch", { name: "Show already in library" }).click();
  await expect
    .poll(() => address(page))
    .toBe("/calendar?kind=movie&owned=1&view=agenda");
  await page.reload();
  await settle(page);
  await expect(
    page.getByRole("switch", { name: "Show already in library" }),
  ).toBeChecked();
  await expect(page.locator("#main")).toContainText("Dune: Part Two");
  await expect(page.locator("#main")).toContainText("In library");

  // A month in which nothing fits says so, and offers the way out.
  const later = shiftMonth(THIS_MONTH, 6);
  await page.goto(`/calendar?month=${later}&kind=movie&owned=1`);
  await expect(
    page.getByRole("heading", { name: "No releases match" }),
  ).toBeVisible();
  await expect(page.locator("#main")).toContainText(
    `Nothing in ${monthLabel(later, LOCALE)} fits these filters.`,
  );
  expect(await violationDetails(page)).toEqual([]);
  await page.getByRole("link", { name: "Clear filters" }).click();
  await expect.poll(() => address(page)).toBe(`/calendar?month=${later}`);
});

test("previous, next and today move a month at a time, with the month in the address", async ({
  page,
}) => {
  await openAs(page, "member", "/calendar?view=agenda");
  await settle(page);
  const next = page.getByRole("link", {
    name: `Next month, ${monthLabel(NEXT_MONTH, LOCALE)}`,
  });
  await next.click();
  await expect
    .poll(() => address(page))
    .toBe(`/calendar?month=${NEXT_MONTH}&view=agenda`);
  await expect(monthHeading(page, NEXT_MONTH)).toBeVisible();
  await expect(agendaDay(page, `${NEXT_MONTH}-05`)).toContainText(
    "Oppenheimer",
  );
  // The control that was used keeps the focus.
  await expect(page.getByRole("link", { name: /^Next month, / })).toBeFocused();

  await page.getByRole("link", { name: /^Previous month, / }).click();
  await page.getByRole("link", { name: /^Previous month, / }).click();
  const previous = shiftMonth(THIS_MONTH, -1);
  await expect
    .poll(() => address(page))
    .toBe(`/calendar?month=${previous}&view=agenda`);
  await expect(agendaDay(page, `${previous}-22`)).toContainText("Arrival");

  // Back undoes a step; Today returns to the month the viewer is in.
  await page.goBack();
  await expect.poll(() => address(page)).toBe("/calendar?view=agenda");
  await page.goForward();
  await page.getByRole("link", { name: "Today", exact: true }).click();
  await expect
    .poll(() => page.url())
    .toMatch(new RegExp(String.raw`/calendar\?view=agenda#day-${TODAY}$`, "u"));
  await expect(monthHeading(page, THIS_MONTH)).toBeVisible();
  await expect(agendaDay(page, TODAY)).toBeInViewport();
});

test("the date field goes to the month a date is in and marks the day", async ({
  page,
}) => {
  await openAs(page, "member", "/calendar?view=agenda");
  await settle(page);
  const day = `${NEXT_MONTH}-14`;
  await page.getByLabel("Go to a date").fill(day);
  await expect
    .poll(() => page.url())
    .toMatch(
      new RegExp(
        String.raw`/calendar\?month=${NEXT_MONTH}&view=agenda#day-${day}$`,
        "u",
      ),
    );
  await expect(agendaDay(page, day)).toHaveAttribute("data-marked", "true");
  await expect(agendaDay(page, day)).toContainText("The Social Network");
  await expect(page.getByLabel("Go to a date")).toHaveValue(day);

  // The same day in the month grid.
  await page.getByRole("link", { name: "Month", exact: true }).click();
  await expect(
    page.getByRole("gridcell", {
      name: new RegExp(`^${dayLabel(day, LOCALE)},`, "u"),
    }),
  ).toHaveAttribute("data-marked", "true");
});

test("the whole range is read by following the cursor, with nothing to press", async ({
  page,
}) => {
  // The API is asked for four releases at a time so the month takes at least
  // three cursor pages even at month-end when week-ahead seeds spill over.
  const cursors: (string | null)[] = [];
  await page.route(CALENDAR_READS, async (route) => {
    const url = new URL(route.request().url());
    cursors.push(url.searchParams.get("cursor"));
    url.searchParams.set("limit", "4");
    await route.continue({ url: url.toString() });
  });
  await openAs(page, "member", "/calendar?view=agenda");
  await settle(page);
  expect(cursors.length).toBeGreaterThanOrEqual(3);
  expect(cursors[0]).toBeNull();
  expect(cursors.slice(1).every((cursor) => cursor !== null)).toBe(true);
  expect(new Set(cursors).size).toBe(cursors.length);
  // A late-month non-owned movie release (day 24 is never hidden by today's
  // date, unlike airing episodes whose availability flips to available after
  // their air date) and the busy day's four releases.
  await expect(agendaDay(page, `${THIS_MONTH}-24`)).toContainText("Anora");
  await expect(agendaDay(page, BUSY).getByRole("listitem")).toHaveCount(4);
  await expect(page.getByRole("button", { name: /more/iu })).toHaveCount(0);
});

test("a failed later page never publishes a partial range", async ({
  page,
}) => {
  let laterPage: Route | undefined;
  await page.route(CALENDAR_READS, (route) => {
    const url = new URL(route.request().url());
    if (url.searchParams.has("cursor")) {
      laterPage = route;
      return;
    }
    url.searchParams.set("limit", "7");
    return route.continue({ url: url.toString() });
  });
  await openAs(page, "member", "/calendar?view=agenda");
  await expect.poll(() => Boolean(laterPage)).toBe(true);
  await expect(page.getByRole("status")).toContainText("Loading the calendar");
  await expect(page.getByRole("list", { name: /^Releases /u })).toHaveCount(0);
  if (laterPage === undefined) throw new Error("No later page was requested");
  await laterPage.fulfill({
    status: 500,
    json: { error: { code: "internal", message: "Internal error" } },
  });
  await expect(page.getByRole("alert")).toContainText(
    "The calendar did not load",
  );
  await expect(page.getByRole("list", { name: /^Releases /u })).toHaveCount(0);

  await page.unroute(CALENDAR_READS);
  await page.getByRole("button", { name: "Try again" }).click();
  await expect(agendaDay(page, BUSY).getByRole("listitem")).toHaveCount(4);
});

test("a failed refresh keeps releases until the server denies access", async ({
  page,
}) => {
  await page.clock.install();
  await openAs(page, "member", "/calendar?view=agenda");
  const releases = agendaDay(page, BUSY).getByRole("listitem");
  await expect(releases).toHaveCount(4);

  let deny = false;
  await page.route(CALENDAR_READS, (route) =>
    route.fulfill({
      status: deny ? 403 : 500,
      json: {
        error: deny
          ? { code: "plex_library_access_required", message: "Access denied" }
          : { code: "internal", message: "Internal error" },
      },
    }),
  );
  await page.clock.fastForward(61_000);
  await page.evaluate(() => {
    globalThis.dispatchEvent(new globalThis.Event("offline"));
    globalThis.dispatchEvent(new globalThis.Event("online"));
  });
  const staleNotice = page.getByRole("status").filter({
    hasText: "The last refresh failed",
  });
  await expect(staleNotice).toBeVisible();
  await expect(releases).toHaveCount(4);
  await expect(page.getByRole("alert")).toHaveCount(0);

  deny = true;
  const accessDenied = "Media could not confirm your Plex access";
  const retry = page.getByRole("button", { name: "Try again" });
  await retry.click();
  const accessError = page.getByRole("alert");
  await expect(accessError).toContainText(accessDenied);
  await expect(releases).toHaveCount(0);
  await expect(staleNotice).toHaveCount(0);

  deny = false;
  await Promise.all([
    page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === "/api/v1/calendar" &&
        response.status() === 500,
    ),
    retry.click(),
  ]);
  await settle(page);
  await expect(accessError).toContainText(accessDenied);
  await expect(releases).toHaveCount(0);

  await page.unroute(CALENDAR_READS);
  await retry.click();
  await expect(releases).toHaveCount(4);
  await expect(accessError).toHaveCount(0);
});

test.describe("when Home and Calendar show the same week", () => {
  test.use({ timezoneId: "UTC" });

  test("Home reuses a fresh Calendar range", async ({ page }) => {
    await page.clock.setFixedTime(new Date("2026-03-08T12:00:00Z"));
    const ranges: [string | null, string | null][] = [];
    await page.route(CALENDAR_READS, (route) => {
      const { searchParams } = new URL(route.request().url());
      ranges.push([searchParams.get("from"), searchParams.get("to")]);
      return route.fulfill({ json: { events: [], nextCursor: null } });
    });
    await openAs(page, "member", "/calendar?view=week");
    await expect(
      page.getByRole("heading", {
        name: /^Nothing on the calendar for the week/u,
      }),
    ).toBeVisible();

    await page.getByRole("link", { name: "Home", exact: true }).click();
    await expect(
      page.getByRole("heading", { level: 1, name: "Home" }),
    ).toBeVisible();
    await settle(page);
    expect(ranges).toEqual([["2026-03-08", "2026-03-14"]]);
  });
});

test("the calendar takes the same room while it loads, then says when it could not", async ({
  page,
}) => {
  const held: Route[] = [];
  await page.route(CALENDAR_READS, (route) => {
    held.push(route);
  });
  await openAs(page, "member", "/calendar?view=month");
  // The month's own days are drawn while it loads; only the label is read.
  await expect(page.getByRole("status")).toContainText("Loading the calendar");
  const loading = await page.locator("#main table").boundingBox();
  await page.unroute(CALENDAR_READS);
  await Promise.all(held.map(async (route) => route.fallback()));
  await settle(page);
  const loaded = await page.getByRole("grid").boundingBox();
  expect(loaded?.y).toBe(loading?.y);
  expect(loaded?.width).toBe(loading?.width);

  // A failed read is an error state with a way to try again.
  await page.route(CALENDAR_READS, (route) =>
    route.fulfill({
      status: 500,
      contentType: "application/json",
      body: JSON.stringify({
        error: { code: "internal", message: "Internal error" },
      }),
    }),
  );
  await page.getByRole("link", { name: /^Next month, / }).click();
  await expect(page.getByRole("alert")).toContainText(
    "The calendar did not load",
  );
  expect(await violationDetails(page)).toEqual([]);
  await page.unroute(CALENDAR_READS);
  await page.getByRole("button", { name: "Try again" }).click();
  await expect(page.getByRole("grid")).toBeVisible();
  await expect(page.getByRole("alert")).toHaveCount(0);
});

test("a household with nothing on the calendar is pointed at Discover", async ({
  page,
}) => {
  await inScenario(page, "new-household");
  await openAs(page, "member", "/calendar");
  await settle(page);
  await expect(
    page.getByRole("heading", {
      name: `Nothing on the calendar for ${monthLabel(THIS_MONTH, LOCALE)}`,
    }),
  ).toBeVisible();
  await expect(
    page.getByRole("link", { name: "Find something to watch" }),
  ).toHaveAttribute("href", "/discover");
  expect(await violationDetails(page)).toEqual([]);
});

/*
 * A release date is a civil date. In a zone far behind UTC a date read as a
 * moment slips to the day before; far ahead, a careless "today" slips the
 * other way. March 8, 2026 is also the day United States clocks go forward.
 */
for (const zone of [
  "Pacific/Pago_Pago",
  "America/Los_Angeles",
  "Pacific/Kiritimati",
]) {
  test.describe(`with the viewer in ${zone}`, () => {
    test.use({ timezoneId: zone });

    test("a release stays on the date it was announced for", async ({
      page,
    }) => {
      const answer = CalendarPageSchema.parse({
        events: ["2026-03-01", "2026-03-08", "2026-03-31"].map((date) => ({
          id: `stub:${date}`,
          mediaId: "stub-media",
          rootMediaId: "stub-root",
          artwork: { posterPath: null, backdropPath: null },
          title: `Out on ${date}`,
          seriesTitle: null,
          seasonNumber: null,
          episodeNumber: null,
          kind: "digital",
          region: "US",
          date,
          precision: "day",
          availability: "wanted",
          observedAt: null,
        })),
        nextCursor: null,
      });
      await page.route(CALENDAR_READS, (route) =>
        route.fulfill({
          contentType: "application/json",
          body: JSON.stringify(answer),
        }),
      );
      await openAs(page, "member", "/calendar?month=2026-03&view=month");
      await settle(page);
      const grid = page.getByRole("grid", { name: "March 2026" });
      for (const [date, name] of [
        ["2026-03-01", "Sunday, March 1, 1 release"],
        ["2026-03-08", "Sunday, March 8, 1 release"],
        ["2026-03-31", "Tuesday, March 31, 1 release"],
        ["2026-03-07", "Saturday, March 7, no releases"],
        ["2026-03-09", "Monday, March 9, no releases"],
        ["2026-03-30", "Monday, March 30, no releases"],
      ] as const) {
        // A day's name opens with its date and count; its releases follow.
        await expect(
          grid.getByRole("gridcell", {
            name: new RegExp(`^${name}(?: |$)`, "u"),
          }),
        ).toHaveAttribute("data-date", date);
      }
      // The grid asked for the weeks around March, to the day.
      await page.getByRole("link", { name: "Agenda", exact: true }).click();
      for (const date of ["2026-03-01", "2026-03-08", "2026-03-31"]) {
        await expect(agendaDay(page, date)).toContainText(`Out on ${date}`);
      }
      await expect(
        page.locator("section[aria-labelledby^='day-']"),
      ).toHaveCount(3);
    });
  });
}
