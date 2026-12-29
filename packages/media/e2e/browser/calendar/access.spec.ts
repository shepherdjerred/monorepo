import { expect, type Page, type Response } from "@playwright/test";
import { dayLabel, localToday, monthOf } from "#client/calendar/dates.ts";
import { BUSY_DAY } from "#testing/fixture-api/fixtures/calendar-seeds.ts";
import { openAs, settle, test } from "#e2e/browser/support.ts";

const LOCALE = "en-US";
const THIS_MONTH = monthOf(localToday());
const BUSY = `${THIS_MONTH}-${String(BUSY_DAY).padStart(2, "0")}`;
const CALENDAR_READS = /\/api\/v1\/calendar\?/u;

const agendaDay = (page: Page, date: string) =>
  page.getByRole("region", {
    name: new RegExp(`^${dayLabel(date, LOCALE)}( Today)?$`, "u"),
  });

test("a failed refresh keeps releases until 403 denies Calendar and Home's week, holds 500, and recovers", async ({
  page,
}) => {
  await page.clock.install();
  await openAs(page, "member", "/calendar?view=agenda");
  const releases = agendaDay(page, BUSY).getByRole("listitem");
  await expect(releases).toHaveCount(4);

  // Warm Home's week at t = 40s so it stays fresh when Calendar stales at t = 65s.
  const homeLink = page.getByRole("link", { name: "Home", exact: true });
  await page.clock.fastForward(40_000);
  await homeLink.click();
  const thisWeek = page.locator('section:has(h2:text-is("This week"))');
  await expect(thisWeek.getByRole("listitem").first()).toBeVisible();
  await page.goBack();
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
  await page.clock.fastForward(25_000);
  await page.evaluate(() => {
    globalThis.dispatchEvent(new globalThis.Event("offline"));
    globalThis.dispatchEvent(new globalThis.Event("online"));
  });
  const staleNotice = page
    .getByRole("status")
    .filter({ hasText: "The last refresh failed" });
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

  // Subsequent 500 holds cached 403 on Calendar and on Home's still-fresh week.
  deny = false;
  const is500 = (res: Response) =>
    CALENDAR_READS.test(res.url()) && res.status() === 500;
  await Promise.all([page.waitForResponse(is500), retry.click()]);
  await settle(page);
  await expect(accessError).toContainText(accessDenied);
  await expect(releases).toHaveCount(0);

  await homeLink.click();
  await expect(thisWeek.getByRole("alert")).toContainText(accessDenied);
  await expect(thisWeek.getByRole("listitem")).toHaveCount(0);
  const homeRetry = thisWeek.getByRole("button", { name: "Try again" });
  await Promise.all([page.waitForResponse(is500), homeRetry.click()]);
  await settle(page);
  await expect(thisWeek.getByRole("alert")).toContainText(accessDenied);

  // 200 recovery on Home clears the cached denial for both Home and Calendar.
  await page.unroute(CALENDAR_READS);
  await homeRetry.click();
  await expect(thisWeek.getByRole("listitem").first()).toBeVisible();
  await expect(thisWeek.getByRole("alert")).toHaveCount(0);
  await page.goBack();
  await expect(releases).toHaveCount(4);
  await expect(accessError).toHaveCount(0);
});
