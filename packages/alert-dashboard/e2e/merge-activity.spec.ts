import { expect, test, type Page } from "@playwright/test";
import { MergeListSchema } from "@shepherdjerred/ops-model/merge.ts";
import { MergeActivitySchema } from "@shepherdjerred/ops-model/merge-activity.ts";
import { activityFixture } from "#modules/merge/activity-fixture.ts";
import {
  DESKTOP,
  PHONE,
  gotoLoadedPage,
  horizontalOverflow,
  routeTrpcProcedure,
  violations,
} from "./helpers.ts";

const endpoint = "/api/merge/v1/activity";
const history = (page: Page) =>
  page.getByRole("region", { name: "Selected PR history" });

test.beforeEach(async ({ page }) => {
  await routeTrpcProcedure(page, "ops.hubGraphs", () => true);
});

test.afterEach(async ({ page }) => {
  // The activity page can render while the flag handler still fetches its
  // batched siblings. Finish those requests before Playwright closes the page.
  await page.unrouteAll({ behavior: "wait" });
});

const stages = [
  [0, 2081, "4 PRs are checking together.", "Group · running"],
  [1, 4812, "A shared check failed. Hub split the group.", "Checks · running"],
  [2, 2081, "Hub is merging one group at a time.", "Merge · running"],
  [3, 5201, "#5201 passed on an earlier version of main.", "Passed · old main"],
  [4, 5201, "#5201 passed. Waiting for tests on main.", "Merge · waiting"],
  [5, 5201, "#5201 is on main and published.", "Published"],
] as const;

for (const [stage, pr, title, outcome] of stages) {
  test("merge activity explains " + title, async ({ page }) => {
    const activity = activityFixture(stage);
    await page.route("**/api/merge/v1/activity*", (route) =>
      route.fulfill({ json: activity }),
    );
    await gotoLoadedPage(page, "/merge?pr=" + String(pr));
    await expect(
      page.getByRole("heading", { name: title, exact: true }),
    ).toBeVisible();
    await expect(history(page)).toContainText(outcome);
    if (stage === 1)
      await expect(
        page.getByText(/The cause is still unconfirmed/u),
      ).toBeVisible();
    if (stage === 4)
      await expect(
        page.getByText(
          /Required checks still running on main · Browser tests/u,
        ),
      ).toBeVisible();
  });
}

for (const viewport of [DESKTOP, PHONE]) {
  test(
    "map and timeline preserve PR selection without overflow at " +
      String(viewport.width) +
      "px",
    async ({ page }) => {
      await page.setViewportSize(viewport);
      await gotoLoadedPage(page, "/merge?batch=MB-124&pr=5201");
      for (const [view, region] of [
        ["Map", "Merge map"],
        ["Timeline", "Run history"],
      ] as const) {
        await page.getByRole("button", { name: view, exact: true }).click();
        await expect(page.getByRole("region", { name: region })).toBeVisible();
        await expect(history(page)).toContainText("MB-124");
        await expect(history(page)).toContainText("Passed · old main");
        const overflow = await horizontalOverflow(page);
        expect(overflow.document).toBeLessThanOrEqual(0);
        expect(overflow.main).toBeLessThanOrEqual(0);
        expect(await violations(page)).toEqual([]);
      }
    },
  );
}

test("the agent PR is addressable on both the legacy and activity routes", async ({
  request,
}) => {
  const legacy = await request.get("/api/merge/v1");
  const activity = await request.get(endpoint);
  const lists = [
    MergeListSchema.parse(await legacy.json()),
    MergeActivitySchema.parse(await activity.json()).batches,
  ];
  for (const list of lists) {
    expect(
      list.items.find((batch) => batch.id === "MB-124")?.members,
    ).toMatchObject([{ pr: 5201 }]);
  }
});

test("a stale snapshot hides the retry command, authorization loss clears it, and refresh recovers", async ({
  page,
}) => {
  await gotoLoadedPage(page, "/merge?batch=MB-122&pr=4812&run=details");
  const retry = page.getByRole("button", { name: "Copy retry command" });
  const refresh = page.getByRole("button", { name: "Refresh", exact: true });
  await expect(retry).toBeVisible();
  await expect(history(page)).toContainText(
    "toolkit merge retry MB-122 --expected-attempt 1",
  );
  let status = 503;
  await page.route("**/api/merge/v1/activity*", (route) =>
    route.fulfill({ status }),
  );
  await refresh.click();
  await expect(
    page.getByText(/Refresh failed. Showing the last known queue/u),
  ).toBeVisible();
  await expect(history(page)).toBeVisible();
  await expect(retry).toHaveCount(0);
  status = 403;
  await refresh.click();
  await expect(page.getByText(/Only authorized Hub operators/u)).toBeVisible();
  await expect(history(page)).toHaveCount(0);
  await expect(page.getByRole("main")).not.toContainText("MB-122");
  await page.unroute("**/api/merge/v1/activity*");
  await refresh.click();
  await expect(retry).toBeVisible();
});
