import { expect, test } from "@playwright/test";
import {
  figure,
  gotoLoadedPage,
  horizontalOverflow,
  PHONE,
  violations,
} from "./helpers.ts";

test("serves the bundled Berkeley Mono as a font instead of the SPA fallback", async ({
  request,
}) => {
  const home = await request.get("/");
  const html = await home.text();
  const stylesheets = [
    ...html.matchAll(/href="(\/assets\/[^"]+\.css)"/gu),
  ].flatMap((match) => (match[1] === undefined ? [] : [match[1]]));
  expect(stylesheets.length).toBeGreaterThan(0);
  let font: string | undefined;
  for (const stylesheet of stylesheets) {
    const sheet = await request.get(stylesheet);
    expect(sheet.status()).toBe(200);
    const css = await sheet.text();
    font ??= /\/assets\/BerkeleyMono-Regular-[\w-]+\.woff2/u.exec(css)?.[0];
  }
  expect(font).toBeDefined();
  const response = await request.get(font ?? "");
  const bytes = await response.body();

  expect(response.status()).toBe(200);
  expect(response.headers()["content-type"]).toContain("font/woff2");
  expect(String.fromCodePoint(...bytes.subarray(0, 4))).toBe("wOF2");
});

test("URL-backed filters survive navigation, history, and reload", async ({
  page,
}) => {
  await page.goto("/alerts");
  await expect(page).toHaveTitle("Active alerts · Hub");
  await expect(page.getByRole("link", { name: /DiskFull/u })).toBeVisible();
  await page.getByLabel("Severity").selectOption("critical");
  await expect(page).toHaveURL(/severity=critical/u);
  await expect(
    page.getByText("All clear — no operational alerts match these filters."),
  ).toBeVisible();
  await page.getByRole("button", { name: "Search and commands" }).click();
  const palette = page.getByRole("dialog", { name: "Search and commands" });
  await expect(palette).toBeVisible();
  await palette.getByRole("combobox").fill("hist");
  await expect(palette.getByRole("option").first()).toHaveText("Go to History");
  await page.keyboard.press("Enter");
  await expect(page).toHaveTitle("History · Hub");
  await page.goBack();
  await expect(page).toHaveURL(/severity=critical/u);
  await page.reload();
  await expect(page.getByLabel("Severity")).toHaveValue("critical");
});

test("search input follows browser history", async ({ page }) => {
  await page.goto("/alerts?q=DiskFull");
  const search = page.getByPlaceholder("Search name, summary, fingerprint…");
  await expect(search).toHaveValue("DiskFull");

  await search.fill("first query");
  await search.press("Enter");
  await expect(page).toHaveURL(/q=first\+query/u);
  await expect(search).toHaveValue("first query");

  await search.fill("second query");
  await search.press("Enter");
  await expect(page).toHaveURL(/q=second\+query/u);

  await page.goBack();
  await expect(page).toHaveURL(/q=first\+query/u);
  await expect(search).toHaveValue("first query");

  await page.goForward();
  await expect(page).toHaveURL(/q=second\+query/u);
  await expect(search).toHaveValue("second query");
});

test("bookmarked history leads to delivery evidence and independent preview states", async ({
  page,
}) => {
  await page.goto(
    "/history?type=opened&severity=warning&from=2026-08-08T00%3A00%3A00Z",
  );
  await expect(
    page.getByRole("combobox", { name: "Event", exact: true }),
  ).toHaveValue("opened");
  await expect(page.getByLabel("From")).toHaveValue("2026-08-08T00:00:00Z");
  await page.getByRole("link", { name: "DiskFull" }).click();
  await expect(page).toHaveTitle("DiskFull · Hub");
  await expect(
    page.getByRole("heading", { name: "Webhook evidence" }),
  ).toBeVisible();
  await expect(page.getByText(/raw retained/u)).toBeVisible();
  await page.getByRole("button", { name: "Load more evidence" }).click();
  const evidence = page.getByRole("region", { name: "Webhook evidence" });
  await expect(evidence.locator("tbody tr")).toHaveCount(2);
  await expect(
    page.getByRole("button", { name: "Load more evidence" }),
  ).not.toBeVisible();
  await expect(page.getByRole("heading", { name: "Prometheus" })).toBeVisible();
  await expect(page.getByText("Loki fixture unavailable")).toBeVisible();
  await expect(page.getByText("No valid trace ID metadata")).toBeVisible();
});

test("an open alert offers real follow-ups and a silence command, not an acknowledgement", async ({
  context,
  page,
}) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await gotoLoadedPage(page, `/alerts/alert_${"a".repeat(32)}`);

  await expect(page.getByRole("button", { name: /acknowledge/iu })).toHaveCount(
    0,
  );
  await expect(
    page.getByRole("button", { name: "Create linked issue" }),
  ).toBeVisible();

  const shown = await page
    .getByRole("region", { name: "Silence command" })
    .textContent();
  expect(shown).toContain(
    `'alertname="DiskFull"' 'severity="warning"' 'namespace="storage"' 'pod="storage-0"'`,
  );
  await page.getByRole("button", { name: "Copy silence command" }).click();
  await expect(page.getByRole("button", { name: "Copied" })).toBeVisible();
  expect(
    await page.evaluate(() => globalThis.navigator.clipboard.readText()),
  ).toBe(shown);
  expect(await violations(page)).toEqual([]);

  await page.setViewportSize(PHONE);
  const overflow = await horizontalOverflow(page);
  expect(overflow.document).toBeLessThanOrEqual(0);

  await page.getByRole("link", { name: "Declare incident" }).click();
  await expect(page).toHaveURL(/\/incidents\/new\?/u);
  await expect(page.getByLabel("Title (required)")).toHaveValue(
    "DiskFull: Storage volume is nearly full",
  );
  await expect(page.getByLabel("What is happening")).toHaveValue(
    `Alert: DiskFull\nHub link: https://hub.tailnet-1a49.ts.net/alerts/alert_${"a".repeat(32)}`,
  );
});

test("malformed alert bookmarks render a not-found state", async ({ page }) => {
  await page.goto("/alerts/foo");

  await expect(page).toHaveTitle("Alert not found · Hub");
  await expect(page.getByText("Alert not found.")).toBeVisible();
});

test("malformed dashboard bookmarks render a filter error", async ({
  page,
}) => {
  await page.goto("/alerts?state=typo");

  await expect(page).toHaveTitle("Active alerts · Hub");
  await expect(page.getByText("Invalid active alert filters.")).toBeVisible();
  await expect(
    page.getByRole("link", { name: /ResolvedFixture/u }),
  ).not.toBeVisible();
});

test("history date filters retain partial input until blur", async ({
  page,
}) => {
  await page.goto("/history");
  const from = page.getByLabel("From");

  await from.fill("2");
  await expect(page).toHaveURL("/history");
  await expect(page.getByText("Invalid history filters.")).not.toBeVisible();

  await from.blur();
  await expect(page).toHaveURL(/from=2/u);
  await expect(page.getByText("Invalid history filters.")).toBeVisible();

  await from.fill("2026-08-08T00:00:00Z");
  await from.blur();
  await expect(page).toHaveURL(/from=2026-08-08T00%3A00%3A00Z/u);
  await expect(page.getByText("Invalid history filters.")).not.toBeVisible();
});

test("history exposes every cursor page", async ({ page }) => {
  await page.goto("/history?alertname=PaginationFixture");
  const events = page
    .getByRole("table", { name: "Events" })
    .locator("tbody tr");
  await expect(events).toHaveCount(100);

  await page.getByRole("button", { name: "Load older events" }).click();

  await expect(events).toHaveCount(101);
  await expect(
    page.getByRole("button", { name: "Load older events" }),
  ).not.toBeVisible();
});

test("dashboard exposes every cursor page", async ({ page }) => {
  await page.goto("/alerts?q=PaginationFixture");
  // Each alert is one row; the severity and same-name group rows are not.
  const alertRows = page.locator("table tbody tr[data-alert-id]");
  await expect(alertRows).toHaveCount(100);

  await page.getByRole("button", { name: "Load more alerts" }).click();

  await expect(alertRows).toHaveCount(101);
  await expect(
    page.getByRole("button", { name: "Load more alerts" }),
  ).not.toBeVisible();
});

test("semantic navigation is keyboard reachable and responsive", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/alerts");
  // Wait for the client-rendered shell before testing its first keyboard stop.
  await expect(page.locator("main h1")).toBeVisible();
  await page.keyboard.press("Tab");
  await expect(
    page.getByRole("link", { name: "Skip to content" }),
  ).toBeFocused();
  const table = page.getByRole("table");
  await expect(table).toBeVisible();
  const tableBox = await table.boundingBox();
  if (tableBox === null)
    throw new Error("Responsive alert table has no bounds");
  expect(tableBox.width).toBeLessThanOrEqual(362);
  await expect(table.locator('td[data-label="Last seen"]')).toBeVisible();
  // At phone width the navigation lives in a drawer behind the top bar; its
  // button is the next stop after the skip link.
  await page.keyboard.press("Tab");
  await expect(
    page.getByRole("button", { name: "Open navigation" }),
  ).toBeFocused();
  await page.keyboard.press("Enter");
  const drawer = page.getByRole("dialog", { name: "Navigation" });
  await expect(
    drawer.getByRole("navigation", { name: "Primary navigation" }),
  ).toBeVisible();
  await drawer.getByRole("link", { name: "System" }).click();
  await expect(drawer).toBeHidden();
  await expect(page).toHaveTitle("System · Hub");
  await expect(page.getByRole("rowheader", { name: "Database" })).toBeVisible();
  await expect(
    page.getByRole("definition").filter({ hasText: "disabled" }),
  ).toBeVisible();
});

test("a failed refresh keeps the alerts on screen behind a stale notice", async ({
  page,
}) => {
  // The degraded state is the one this app gained when it moved to `Loaded`:
  // before, any query error replaced the dashboard, discarding alerts an
  // operator could still act on. Load once so the cache is warm, then fail
  // every subsequent tRPC call and refresh.
  const staleNotice = page.getByRole("status").filter({
    hasText: "Showing the last known data. The most recent refresh failed.",
  });
  await page.goto("/alerts");
  await expect(page.getByRole("link", { name: /DiskFull/u })).toBeVisible();
  await expect(staleNotice).toBeHidden();

  await page.route("**/trpc/**", async (route) => {
    await route.fulfill({
      status: 500,
      contentType: "application/json",
      body: JSON.stringify([
        { error: { message: "upstream unavailable", code: -32_603 } },
      ]),
    });
  });

  await page.getByRole("button", { name: "Refresh alerts" }).click();

  await expect(staleNotice).toBeVisible();
  // The point of `degraded`: the data is still there.
  await expect(page.getByRole("link", { name: /DiskFull/u })).toBeVisible();
  await expect(page.getByText("Could not load alerts.")).toBeHidden();
});

test("separates Ops alerts (/alerts) from House chores (/house) and scopes History", async ({
  page,
}) => {
  await page.goto("/");
  await figure(page.getByLabel("At a glance"), /House/u)
    .getByRole("link")
    .click();
  await expect(page).toHaveURL(/\/house$/u);
  await expect(page).toHaveTitle("House · Hub");
  await expect(page.getByText("Home & pet care")).toBeVisible();

  const houseSummary = page.getByRole("region", { name: "House summary" });
  await expect(houseSummary.locator(".ui-strip-cell")).toHaveText([
    "Open chores3",
    "Urgent1 Warning",
    "Routine2",
    "Silenced0",
  ]);

  const houseTable = page.getByRole("table");
  await expect(houseTable.getByRole("columnheader")).toHaveText([
    "Priority",
    "Chore / item",
    "Device / area",
    "State",
    "Opened",
  ]);
  await expect(
    houseTable.getByRole("link", { name: /Litter-Robot waste drawer/u }),
  ).toBeVisible();
  await expect(houseTable).toContainText("Litter-Robot 4");
  await expect(houseTable).toContainText("Downstairs Roborock");
  await expect(houseTable).toContainText("Dockstream Fountain");
  await expect(houseTable).not.toContainText("DiskFull");

  // Ops Active (/alerts) excludes House chores and defaults Suppression to Active (unsuppressed).
  await page.goto("/alerts");
  await expect(page.getByLabel("Suppression")).toHaveValue("");
  await expect(page.getByRole("link", { name: /DiskFull/u })).toBeVisible();
  await expect(
    page.getByRole("link", { name: /RoborockConsumableDue/u }),
  ).toHaveCount(0);
  await expect(
    page.getByRole("link", { name: /LitterRobotWasteDrawerNearlyFull/u }),
  ).toHaveCount(0);

  // Chore history link opens /history?scope=house with aria-current="page" on House.
  await page.goto("/house");
  await page.getByRole("link", { name: "Chore history" }).click();
  await expect(page).toHaveURL(/\/history\?scope=house$/u);
  const scopeNav = page.getByRole("navigation", { name: "History scope" });
  await expect(scopeNav.getByRole("link", { name: "House" })).toHaveAttribute(
    "aria-current",
    "page",
  );
  await expect(scopeNav.getByRole("link", { name: "Ops" })).not.toHaveAttribute(
    "aria-current",
  );
  const historyEvents = page
    .getByRole("table", { name: "Events" })
    .locator("tbody tr");
  await expect(historyEvents).toHaveCount(3);
  await expect(
    page.getByRole("link", { name: "RoborockConsumableDue" }),
  ).toBeVisible();
  await expect(page.getByRole("link", { name: "DiskFull" })).toHaveCount(0);

  await scopeNav.getByRole("link", { name: "All" }).click();
  await expect(page).toHaveURL(/\/history\?scope=all$/u);
  await expect(scopeNav.getByRole("link", { name: "All" })).toHaveAttribute(
    "aria-current",
    "page",
  );
  await expect(historyEvents).toHaveCount(4);

  await scopeNav.getByRole("link", { name: "Ops" }).click();
  await expect(page).toHaveURL(/\/history\?scope=ops$/u);
  await expect(scopeNav.getByRole("link", { name: "Ops" })).toHaveAttribute(
    "aria-current",
    "page",
  );
  await expect(historyEvents).toHaveCount(1);
});
