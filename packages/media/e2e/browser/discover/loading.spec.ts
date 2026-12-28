import { expect, type Page, type Route } from "@playwright/test";
import { inScenario, openAs, settle, test } from "#e2e/browser/support.ts";

const search = (page: Page) =>
  page.getByRole("searchbox", { name: "Search films and series" });
const results = (page: Page) =>
  page.getByRole("list", { name: "Search results" });

test.describe("Discover loading and recovery", () => {
  test("waiting for a new search keeps previous titles without reporting their count or pagination", async ({
    page,
  }) => {
    const waitForEmpty = Promise.withResolvers<Route>();
    const waitForDune = Promise.withResolvers<Route>();
    await page.route(
      /\/api\/v1\/catalog\/search\?q=zzzz&page=1$/u,
      waitForEmpty.resolve,
    );
    await page.route(
      /\/api\/v1\/catalog\/search\?q=dune&page=1$/u,
      waitForDune.resolve,
    );
    await openAs(page, "member", "/discover?q=the");
    const summary = page.locator("#main p.sr-only[role=status]");
    const more = page.getByRole("button", { name: "Show more titles" });
    const empty = page.getByRole("heading", { name: "No titles match" });
    await expect(summary).toHaveText("20 titles shown, more to load");
    await expect(more).toBeVisible();

    await search(page).fill("zzzz");
    await expect(summary).toHaveText("Searching for “zzzz”");
    await expect(results(page)).toHaveAttribute("aria-busy", "true");
    await expect(results(page).getByRole("listitem")).toHaveCount(20);
    await expect(more).toHaveCount(0);
    await expect(empty).toHaveCount(0);
    const emptyResponse = await waitForEmpty.promise;
    await emptyResponse.fallback();
    await expect(summary).toHaveText("No titles match “zzzz”");
    await expect(empty).toBeVisible();

    await search(page).fill("dune");
    await expect(summary).toHaveText("Searching for “dune”");
    await expect(
      page.getByText("Loading titles", { exact: true }),
    ).toBeVisible();
    await expect(empty).toHaveCount(0);
    const duneResponse = await waitForDune.promise;
    await duneResponse.fallback();
    await expect(summary).toHaveText("2 titles shown");
    await expect(search(page)).toBeFocused();
  });

  test("retrying a failed next page keeps the current rows and requests that page again", async ({
    page,
  }) => {
    let nextPageReads = 0;
    await page.route(
      /\/api\/v1\/catalog\/search\?q=the&page=2$/u,
      async (route) => {
        nextPageReads += 1;
        await (nextPageReads === 1
          ? route.fulfill({
              status: 502,
              json: {
                error: {
                  code: "catalog_unavailable",
                  message: "Catalog unavailable",
                },
              },
            })
          : route.fallback());
      },
    );
    await openAs(page, "member", "/discover?q=the");
    const cards = results(page).getByRole("listitem");
    await expect(cards).toHaveCount(20);
    await page.getByRole("button", { name: "Show more titles" }).press("Enter");
    await expect(page.getByText("More titles could not load.")).toBeVisible();
    await expect(cards).toHaveCount(20);

    // The retried page can describe a different Plex access state, even while
    // the first page keeps the answers it was given.
    await inScenario(page, "stale-library-access");
    const retry = page.getByRole("button", {
      name: "Retry loading more titles",
    });
    await expect(retry).toBeFocused();
    await retry.press("Enter");
    await expect(cards).toHaveCount(26);
    expect(nextPageReads).toBe(2);
    await expect(page.getByText("More titles could not load.")).toHaveCount(0);
    await expect(
      page.getByRole("region", {
        name: "Media could not confirm your Plex access just now",
      }),
    ).toHaveCount(1);
    await expect(
      results(page).getByRole("link", {
        name: "Ready to watch The Godfather Film, 1972 Others follow this",
      }),
    ).toBeVisible();
  });

  test("a denial on a later page hides the whole list through a failed refresh", async ({
    page,
  }) => {
    let nextPageStatus = 403;
    const nextPage = "/api/v1/catalog/search?q=the&page=2";
    await page.route(nextPage, async (route) => {
      await route.fulfill({
        status: nextPageStatus,
        json: {
          error: { code: "read_failed", message: "Catalog access denied." },
        },
      });
    });
    await openAs(page, "member", "/discover?q=the");
    const cards = results(page).getByRole("listitem");
    await expect(cards).toHaveCount(20);
    await page.getByRole("button", { name: "Show more titles" }).click();
    const alert = page.getByRole("alert");
    await expect(alert).toContainText("Catalog access denied.");
    await expect(cards).toHaveCount(0);

    nextPageStatus = 502;
    const retry = alert.getByRole("button", { name: "Try again" });
    const [failure] = await Promise.all([
      page.waitForResponse(
        (response) =>
          response.url().endsWith(nextPage) && response.status() === 502,
      ),
      retry.click(),
    ]);
    await failure.finished();
    await settle(page);
    await expect(alert).toContainText("Catalog access denied.");
    await expect(cards).toHaveCount(0);

    await page.unroute(nextPage);
    await retry.click();
    await expect(cards).toHaveCount(26);
    await expect(alert).toHaveCount(0);
  });

  for (const term of ["the", "zzzz"]) {
    test(`a refresh failure keeps the accepted result for ${term}`, async ({
      page,
    }) => {
      await page.clock.install();
      await openAs(page, "member", `/discover?q=${term}`);
      const snapshot =
        term === "the"
          ? results(page).getByRole("listitem").first()
          : page.getByRole("heading", { name: "No titles match" });
      await expect(snapshot).toBeVisible();

      await inScenario(page, "catalog-unavailable");
      await page.clock.fastForward(121_000);
      await page.evaluate(() => {
        globalThis.dispatchEvent(new globalThis.Event("offline"));
        globalThis.dispatchEvent(new globalThis.Event("online"));
      });
      const notice = page.getByText(
        "The last refresh failed. Showing the last known results.",
      );
      await expect(notice).toBeVisible();
      await expect(snapshot).toBeVisible();
      await expect(page.getByRole("alert")).toHaveCount(0);

      await inScenario(page, "default");
      await page.getByRole("button", { name: "Try again" }).click();
      await expect(notice).toHaveCount(0);
      await expect(snapshot).toBeVisible();
    });
  }
});
