import { expect, test, type Page } from "@playwright/test";
import {
  MergeListSchema,
  type MergeStatus,
} from "@shepherdjerred/ops-model/merge.ts";
import {
  DESKTOP,
  PHONE,
  expectPagesFitViewport,
  gotoLoadedPage,
  horizontalOverflow,
  violations,
} from "./helpers.ts";

const endpoint = "/api/merge/v1";
const refresh = (page: Page) =>
  page.getByRole("button", { name: "Refresh", exact: true });
const details = (page: Page, id = "MB-123") =>
  page.getByRole("region", { name: id + " details", exact: true });
const toggle = (page: Page, id = "MB-123") =>
  page.getByRole("button", { name: id + " details", exact: true });
const inspect = (page: Page, id = "MB-123") =>
  page.getByRole("button", { name: "Details for " + id, exact: true }).click();
const changeView = (page: Page, name: "List" | "Board") =>
  page.getByRole("button", { name, exact: true }).click();

async function firstBatch(page: Page): Promise<MergeStatus> {
  const result = await page.request.get(endpoint);
  const [first] = MergeListSchema.parse(await result.json()).items;
  if (!first) throw new Error("Expected a populated queue");
  return first;
}

async function checkLayout(page: Page) {
  const overflow = await horizontalOverflow(page);
  expect(overflow.main).toBeLessThanOrEqual(0);
  expect(overflow.document).toBeLessThanOrEqual(0);
  expect(await violations(page)).toEqual([]);
}

for (const viewport of [DESKTOP, PHONE]) {
  test(
    "Board selection opens ordered evidence and timing in List at " +
      String(viewport.width) +
      "px",
    async ({ page }) => {
      const methods = new Set<string>();
      page.on("request", (request) => {
        if (request.url().includes("/api/merge/"))
          methods.add(request.method());
      });
      await expectPagesFitViewport(page, viewport, ["/merge"]);
      await expect(page).toHaveTitle("Merge queue · Hub");
      await expect(
        page.getByRole("region", { name: "Merge progress for MB-121" }),
      ).toBeVisible();
      await expect(page.getByText("Store merge queue attempts")).toBeVisible();
      await expect(page.getByText(/Position 1/u)).toBeVisible();
      await checkLayout(page);
      await inspect(page);
      await expect(toggle(page)).toBeFocused();
      const row = details(page);
      await expect(row).toContainText("integration tests failed");
      await expect(row.getByRole("link", { name: /^#4817/u })).toHaveAttribute(
        "href",
        /pull\/4817$/u,
      );
      await expect(
        row.getByRole("link", { name: "View CI run" }),
      ).toHaveAttribute("href", /pipeline\/2854$/u);
      await expect(row).toContainText("Stack order");
      await expect(row).toContainText(
        "toolkit merge retry MB-123 --expected-attempt 2",
      );
      await expect(row).toContainText("Attempt 2 timing");
      await expect(row).toContainText("Woodpecker ran for 10m 33s");
      await row.getByText("Previous attempts (1)").click();
      await expect(row).toContainText("previous head");
      await checkLayout(page);
      await toggle(page, "MB-120").click();
      await expect(
        details(page, "MB-120").getByRole("link", {
          name: "Main CI for MB-120",
        }),
      ).toHaveAttribute("href", /pipeline\/2851$/u);
      await changeView(page, "Board");
      await expect(
        page.getByRole("button", { name: "Select MB-120" }),
      ).toHaveAttribute("aria-pressed", "true");
      expect([...methods]).toEqual(["GET"]);
    },
  );
}

test("refresh failure retains a snapshot, disables retry and clears the view on access loss", async ({
  page,
}) => {
  await gotoLoadedPage(page, "/merge");
  await inspect(page);
  await expect(
    page.getByRole("button", { name: "Copy retry command" }),
  ).toBeVisible();
  let status = 503;
  await page.route("**/api/merge/v1", (route) =>
    route.fulfill({ status, json: { items: [] } }),
  );
  await refresh(page).click();
  await expect(
    page.getByText("Refresh failed.", { exact: false }),
  ).toBeVisible();
  await expect(details(page)).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Copy retry command" }),
  ).toHaveCount(0);
  status = 403;
  await refresh(page).click();
  await expect(page.getByText(/Only authorized Hub operators/u)).toBeVisible();
  await expect(page.getByText("MB-123", { exact: true })).toHaveCount(0);
  status = 404;
  await refresh(page).click();
  await expect(page.getByText(/Merge is not configured/u)).toBeVisible();
  status = 200;
  await refresh(page).click();
  await expect(
    page.getByText(/No pull requests have been submitted/u),
  ).toBeVisible();
});

test("shared search, keyboard selection and pending checks survive refresh without false repair prompts", async ({
  page,
}) => {
  await gotoLoadedPage(page, "/merge");
  const search = page.getByRole("searchbox", { name: "Search batches" });
  await page.keyboard.press("/");
  await expect(search).toBeFocused();
  await search.fill("hub-2-facet-pages");
  await expect(
    page.getByRole("button", { name: "Select MB-123" }),
  ).toBeVisible();
  await expect(page.getByRole("button", { name: "Select MB-121" })).toHaveCount(
    0,
  );
  await changeView(page, "List");
  await expect(details(page)).toBeVisible();
  await search.fill("no such batch");
  await page.getByRole("button", { name: "Clear filters" }).click();
  await toggle(page).focus();
  await page.keyboard.press("ArrowDown");
  await expect(toggle(page, "MB-121")).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  const pending = details(page, "MB-122");
  await expect(pending).toContainText("Waiting for code review");
  await expect(pending).not.toContainText(/Needs action|Check PR|merge retry/u);
  await refresh(page).click();
  await expect(pending).toBeVisible();
  await toggle(page, "MB-122").press("Escape");
  await expect(pending).toHaveCount(0);
});

test("timing denial retires protected metadata even if a later list read fails", async ({
  page,
}) => {
  await page.route("**/api/merge/v1/*/timing", (route) =>
    route.fulfill({ status: 403 }),
  );
  await gotoLoadedPage(page, "/merge");
  await inspect(page);
  const denied = page.getByText(/Only authorized Hub operators/u);
  await expect(denied).toBeVisible();
  await page.route("**/api/merge/v1", (route) =>
    route.fulfill({ status: 503 }),
  );
  await refresh(page).click();
  await expect(denied).toBeVisible();
  await expect(
    page.getByText(/MB-123|merge retry|Playwright visual/u),
  ).toHaveCount(0);
});

test("a phone inspector closes when its batch leaves the filter", async ({
  page,
}) => {
  const blocked = await firstBatch(page);
  let items = [blocked, { ...blocked, id: "MB-124" }];
  await page.setViewportSize(PHONE);
  await page.route("**/api/merge/v1", (route) =>
    route.fulfill({ json: { items } }),
  );
  await gotoLoadedPage(page, "/merge");
  await page.getByRole("button", { name: /Needs action 2/u }).click();
  await inspect(page);
  await expect(details(page)).toBeVisible();
  items = items.map((item) =>
    item.id === "MB-123"
      ? { ...item, state: "queued", needsAction: false }
      : item,
  );
  await refresh(page).click();
  await expect(toggle(page)).toHaveCount(0);
  await expect(toggle(page, "MB-124")).toHaveAttribute(
    "aria-expanded",
    "false",
  );
});

test("a full stack remains readable in dark mode when titles and timing are absent", async ({
  page,
}) => {
  const blocked = await firstBatch(page);
  const members = Array.from({ length: 15 }, (_, index) => ({
    pr: 4803 + index,
    headSha: "f".repeat(40),
  }));
  const long = { ...blocked, members, reason: "Check " + "e".repeat(450) };
  await page.route("**/api/merge/v1", (route) =>
    route.fulfill({ json: { items: [long] } }),
  );
  await page.route("**/api/v1/ops/facets/github", (route) =>
    route.fulfill({ status: 403 }),
  );
  await page.route("**/api/merge/v1/*/timing", (route) =>
    route.fulfill({ status: 404 }),
  );
  await page.emulateMedia({ colorScheme: "dark" });
  await page.setViewportSize({ width: 320, height: 660 });
  await gotoLoadedPage(page, "/merge");
  await checkLayout(page);
  await inspect(page);
  await expect(page.getByText(/Timing unavailable/u)).toBeVisible();
  await expect(
    details(page).getByRole("link", { name: /View pull request/u }),
  ).toHaveCount(15);
  const last = details(page).getByRole("link", { name: /^#4817/u });
  await last.scrollIntoViewIfNeeded();
  await expect(last).toBeInViewport();
  await checkLayout(page);
});
