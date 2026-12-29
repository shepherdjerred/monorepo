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
  routeTrpcProcedure,
  violations,
} from "./helpers.ts";

test.beforeEach(async ({ page }) => {
  await routeTrpcProcedure(page, "ops.hubGraphs", () => false);
});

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
  // The heading appears before the batches do, and the loading line is held
  // back for a moment, so a loaded-looking page may not have the search yet.
  await expect(search).toBeVisible();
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

test("active merge trains strip and batch train badges pass layout and accessibility checks", async ({
  page,
}) => {
  const initialResponse = await page.request.get(endpoint);
  const baseItems = MergeListSchema.parse(
    await initialResponse.json(),
  ).items.map((item) =>
    item.id === "MB-121" || item.id === "MB-122"
      ? { ...item, trainId: "MT-7" }
      : item,
  );
  const baseSha = "b".repeat(40);
  await page.route("**/api/merge/v1", (route) =>
    route.fulfill({ json: { items: baseItems } }),
  );
  await page.route("**/api/merge/v1/trains", (route) =>
    route.fulfill({
      json: {
        items: [
          {
            id: "MT-7",
            attempt: 1,
            revision: 3,
            baseSha,
            branchName: "merge-train/MT-7-a1",
            trainSha: "c".repeat(40),
            state: "verifying",
            terminal: false,
            needsAction: false,
            parentTrainId: null,
            pipelineUrl: "https://woodpecker.sjer.red/repos/1/pipeline/29500",
            reason: "Running combined Merge Train CI (#29500)",
            members: [
              {
                batchId: "MB-121",
                status: "included",
                members: [{ pr: 2081, headSha: "1".repeat(40) }],
                expectedTreeSha: "2".repeat(40),
                githubRequestId: null,
                landedCommits: [],
              },
              {
                batchId: "MB-122",
                status: "included",
                members: [{ pr: 4812, headSha: "3".repeat(40) }],
                expectedTreeSha: "4".repeat(40),
                githubRequestId: null,
                landedCommits: [],
              },
            ],
            createdAt: "2026-12-21T18:00:00Z",
            updatedAt: "2026-12-21T18:02:00Z",
          },
          {
            id: "MT-6",
            attempt: 1,
            revision: 4,
            baseSha,
            branchName: null,
            trainSha: null,
            state: "merged",
            terminal: true,
            needsAction: false,
            parentTrainId: "MT-5",
            mainPipeline: {
              id: 29_490,
              url: "https://woodpecker.sjer.red/repos/1/pipeline/29490",
              status: "success",
              urls: ["https://woodpecker.sjer.red/repos/1/pipeline/29490"],
              reason: "Published Merge Train tip",
              duplicateCount: 0,
            },
            reason: "Merged 2 batches",
            members: [
              {
                batchId: "MB-120",
                status: "landed",
                members: [{ pr: 4810, headSha: "5".repeat(40) }],
                expectedTreeSha: "6".repeat(40),
                githubRequestId: null,
                landedCommits: ["7".repeat(40)],
              },
            ],
            createdAt: "2026-12-21T17:40:00Z",
            updatedAt: "2026-12-21T17:50:00Z",
          },
        ],
      },
    }),
  );
  for (const viewport of [DESKTOP, PHONE]) {
    await page.setViewportSize(viewport);
    await gotoLoadedPage(page, "/merge");
    const strip = page.getByRole("region", { name: "Merge trains" });
    await expect(strip).toBeVisible();
    await expect(strip).toContainText("MT-7");
    await expect(strip).toContainText("verifying");
    await expect(strip).toContainText("2 batches: #2081, #4812");
    await expect(strip).toContainText("from MT-5");
    await expect(
      strip.getByRole("link", { name: /CI/u }).first(),
    ).toHaveAttribute("href", /pipeline\/29500$/u);
    await checkLayout(page);

    // Click MT-7 to inspect its member batches, filter the queue, and verify List train grouping.
    await strip.getByRole("button", { name: "Select MT-7" }).click();
    const trainDetail = page.getByRole("region", {
      name: "MT-7 train details",
    });
    await expect(trainDetail).toBeVisible();
    await expect(trainDetail).toContainText("MB-121");
    await expect(trainDetail).toContainText("MB-122");
    await expect(trainDetail).toContainText("merge-train/MT-7-a1");
    await trainDetail
      .getByRole("button", { name: "Filter queue to MT-7" })
      .click();
    await expect(
      page.getByRole("button", { name: "Select MB-121" }),
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Select MB-123" }),
    ).toHaveCount(0);
    await changeView(page, "List");
    await expect(toggle(page, "MB-121")).toBeVisible();
    await checkLayout(page);
    await strip.getByRole("button", { name: "Show all" }).click();
    await trainDetail
      .getByRole("button", { name: "Close MT-7 details" })
      .click();
    await expect(trainDetail).toHaveCount(0);
  }
});
