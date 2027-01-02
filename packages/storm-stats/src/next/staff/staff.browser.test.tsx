import { describe, expect, test } from "vitest";
import { quietDesktop } from "@shepherdjerred/storm-stats/next/staff/test-setup.ts";
import { page } from "vitest/browser";
import { expectAccessible } from "@shepherdjerred/storm-theme/testing/accessibility";
import {
  MODERATOR,
  STAFF,
  openSite,
} from "@shepherdjerred/storm-stats/next/testing/open-site.tsx";
import { PAGE_ANSWERS, REPORT, REPORT_SUMMARY } from "./fixtures.ts";
import {
  EXPLORE,
  SERVER_ANSWERS,
} from "@shepherdjerred/storm-stats/next/server/fixtures.ts";

const PHONE: [number, number] = [390, 844];

const PAGES = [
  ["/staff/network", "Network", "Join addresses"],
  ["/staff/bounces", "Joins and bounces", "Recent refused logins and kicks"],
  ["/staff/query", "Player query", "Matched players"],
] as const;

const heading = (level: number, name: string) =>
  page.getByRole("heading", { level, name, exact: true });

quietDesktop();

describe("staff pages", () => {
  test.each(PAGES)("%s shows its panels", async (address, name, panel) => {
    await openSite(address, { answers: { ...STAFF_ANSWERS } });
    await expect.element(heading(1, name)).toBeVisible();
    await expect.element(heading(2, panel)).toBeVisible();
    await expectAccessible();
  });

  test.each(["light", "dark"] as const)("fit a phone in %s", async (mode) => {
    await page.viewport(...PHONE);
    const router = await openSite("/staff/network", {
      mode,
      answers: { ...STAFF_ANSWERS },
    });
    for (const [address, , panel] of PAGES) {
      await router.navigate({ href: address });
      await expect.element(heading(2, panel)).toBeVisible();
      await expectAccessible();
      expect(document.documentElement.scrollWidth).toBe(PHONE[0]);
    }
  });

  test.each(PAGES)("%s doesn't exist for the public", async (address, name) => {
    // The answers are there; the page must not ask for them.
    const { "/api/v1/viewer": _staff, ...answers } = STAFF_ANSWERS;
    await openSite(address, { answers });
    await expect.element(heading(1, "Page Not Found")).toBeVisible();
    await expect.element(heading(1, name)).not.toBeInTheDocument();
    expect(document.title).toBe("Page Not Found | The Storm");
    expect(document.body.textContent).not.toContain("ts-mc.net/");
    expect(document.body.textContent).not.toContain("join.ts-mc.net");
  });

  test.each([
    ["staff", {}, 0],
    ["a forum moderator", MODERATOR, 1],
  ] as const)(
    "the side list links Moderation for %s only as the top bar does",
    async (_who, extra, links) => {
      await openSite("/staff/network", {
        answers: { ...STAFF_ANSWERS, ...extra },
      });
      await expect.element(heading(2, "Join addresses")).toBeVisible();
      await expect
        .poll(
          () =>
            document.querySelectorAll('.statsSideNav a[href="/moderation"]')
              .length,
        )
        .toBe(links);
    },
  );

  const STAFF_ANSWERS = { ...STAFF, ...PAGE_ANSWERS };

  test("a running query goes in the address", async () => {
    const router = await openSite("/staff/query", {
      answers: {
        ...STAFF_ANSWERS,
        "/api/staff/query?town=Example+Town": STAFF_ANSWERS["/api/staff/query"],
      },
    });
    await page.getByLabelText("Town", { exact: true }).fill("Example Town");
    await page.getByRole("button", { name: "Run query" }).click();
    await expect.element(heading(2, "Matched players")).toBeVisible();
    expect(router.state.location.searchStr).toBe("?town=Example+Town");
  });

  test("running and clearing keep the focus and say how many matched", async () => {
    await openSite("/staff/query", {
      answers: {
        ...STAFF_ANSWERS,
        "/api/staff/query?town=Example+Town": STAFF_ANSWERS["/api/staff/query"],
      },
    });
    const town = page.getByLabelText("Town", { exact: true });
    const run = page.getByRole("button", { name: "Run query" });
    const clear = page.getByRole("button", { name: "Clear filters" });
    await town.fill("Example Town");
    await run.click();
    await expect.element(town).toHaveValue("Example Town");
    await expect.element(run).toHaveFocus();
    await expect
      .element(page.getByRole("status").filter({ hasText: /matched$/u }))
      .toBeInTheDocument();
    await clear.click();
    await expect.element(town).toHaveValue("");
    await expect.element(clear).toHaveFocus();
    // Typed and never run: the address has nothing to change.
    await town.fill("Sample");
    await clear.click();
    await expect.element(town).toHaveValue("");
  });

  test("the address's filters are trimmed before they are shown and asked", async () => {
    await openSite(
      "/staff/query?activityGroups=regular,%20active&countryCode=%20us%20",
      {
        answers: {
          ...STAFF_ANSWERS,
          "/api/staff/query?countryCode=US&activityGroups=regular%2Cactive":
            STAFF_ANSWERS["/api/staff/query"],
        },
      },
    );
    for (const name of ["Regular", "Active"])
      await expect
        .element(page.getByRole("checkbox", { name, exact: true }))
        .toBeChecked();
    await expect.element(heading(2, "Matched players")).toBeVisible();
  });

  test("an old link's bounce filter is kept", async () => {
    await openSite("/staff/query?hasBounce=1", {
      answers: {
        ...STAFF_ANSWERS,
        "/api/staff/query?hasBounce=true": STAFF_ANSWERS["/api/staff/query"],
      },
    });
    await expect
      .element(page.getByRole("checkbox", { name: /refused/u }))
      .toBeChecked();
    await expect.element(heading(2, "Matched players")).toBeVisible();
  });

  test("a forum moderator who isn't staff gets Moderation in the side list", async () => {
    await openSite("/server", {
      answers: { ...SERVER_ANSWERS, ...MODERATOR },
    });
    await expect
      .poll(
        () =>
          document.querySelectorAll('.statsSideNav a[href="/moderation"]')
            .length,
      )
      .toBe(1);
    expect(
      document.querySelectorAll('.statsSideNav a[href^="/staff"]').length,
    ).toBe(0);
  });

  test("only staff see joins by address", async () => {
    const acquisition = {
      web: { visits: 120, copies: 14, coverage: "complete" },
      sources: [
        { address: "join.ts-mc.net", sessions: 90, firstJoins: 6, bounces: 2 },
      ],
    };
    await openSite("/server#community", {
      answers: {
        ...SERVER_ANSWERS,
        ...STAFF,
        "/api/v1/explore?section=acquisition&from=2026-12-24&to=2026-12-30": {
          body: {
            asOf: "2026-12-31T20:00:00Z",
            today: EXPLORE.today,
            trackedFrom: EXPLORE.recordsSince,
            observedThrough: EXPLORE.today,
            current: EXPLORE.current,
            previous: EXPLORE.current,
            days: [],
            engagement: null,
            cohorts: [],
            rates: EXPLORE.rates,
            previousRates: EXPLORE.rates,
            acquisition,
            community: null,
            comparisons: [],
            features: EXPLORE.features,
            total: 0,
            rows: [],
          },
        },
      },
    });
    await expect.element(heading(2, "Where joins come from")).toBeVisible();
    await expect
      .element(page.getByRole("rowheader", { name: "join.ts-mc.net" }))
      .toBeVisible();
    await expectAccessible();
  });

  test("a chosen timeout report shows its seconds", async () => {
    await openSite("/staff/network", {
      answers: {
        ...STAFF_ANSWERS,
        "/api/staff/connection-reports/recent": { body: [REPORT_SUMMARY] },
        "/api/staff/connection-reports/lookup": { body: REPORT },
      },
    });
    await page.getByLabelText("Report code").fill(REPORT.code);
    await page.getByRole("button", { name: "Find report" }).click();
    await expect
      .element(page.getByRole("slider", { name: "Seconds before timeout" }))
      .toBeVisible();
    await expectAccessible();
  });
});
