import { expect, test, type Page } from "@playwright/test";

import { opsFacetResponseSchema } from "#shared/ops-schema";
import {
  LONG_UPDATE_NAME,
  volumeRenovateFacet,
} from "#test-fixtures/renovate-volume";

import {
  DESKTOP,
  gotoLoadedPage,
  horizontalOverflow,
  PHONE,
  routeTrpcProcedure,
  violations,
} from "./helpers.ts";

/** Serves a scan of the live one's size instead of the six-update fixture. */
async function openFullSizeQueue(page: Page, path = "/renovate") {
  await routeTrpcProcedure(page, "ops.facet", async ({ fetchUpstream }) => {
    const facet = opsFacetResponseSchema("renovate").parse(
      await fetchUpstream(),
    );
    if (facet.data === null) throw new Error("Missing Renovate fixture");
    return { ...facet, data: volumeRenovateFacet(facet.data, Date.now()) };
  });
  await gotoLoadedPage(page, path);
  const queue = page.getByRole("table", {
    name: "Grouped Renovate update queue",
  });
  return { queue, rows: queue.locator("tbody tr[data-key]") };
}

test("/renovate groups, filters and sorts a full-size queue", async ({
  page,
}) => {
  await page.setViewportSize(DESKTOP);
  const { queue, rows } = await openFullSizeQueue(page);
  await expect(rows).toHaveCount(25);
  // A known-vulnerability fix leads even while it can only wait.
  await expect(rows.first()).toContainText("session-store");
  await expect(rows.first()).toContainText("Vulnerability fix");
  await expect(rows.first()).toContainText("Baking");
  await expect(rows.nth(1)).toContainText("Forum security announcement");
  await expect(rows.nth(1)).toContainText("Security");
  await expect(rows.nth(1)).toContainText("Installed 2.3.13");
  await expect(rows.nth(2)).toContainText("@telemetry/*");

  const search = page.getByRole("searchbox", { name: "Filter updates" });
  await page.keyboard.press("/");
  await expect(search).toBeFocused();
  await search.fill("#5165");
  await expect(rows).toHaveCount(1);
  await expect(page.getByText(/^1 of \d+ groups$/u)).toBeVisible();
  await expect(rows.getByRole("link", { name: "PR #5165" })).toHaveAttribute(
    "href",
    "https://github.com/shepherdjerred/monorepo/pull/5165",
  );

  await search.fill("nothing-has-this-name");
  await expect(page.getByText("No matching groups.")).toBeVisible();
  await page.getByRole("button", { name: "Reset filters" }).click();
  await expect(rows).toHaveCount(25);

  await page.getByRole("radio", { name: /^Baking/u }).click();
  await expect(rows.first()).toContainText("Baking");
  await page.getByRole("radio", { name: /^All/u }).click();

  await page.getByRole("button", { name: "Filters", exact: true }).click();
  await page.getByLabel("Effort", { exact: true }).selectOption("xs");
  await page.keyboard.press("Escape");
  await expect(rows).toHaveCount(1);
  await expect(rows).toContainText("schema-kit");
  await page.getByRole("button", { name: "Clear filters" }).click();

  await page.getByLabel("Sort", { exact: true }).selectOption("name");
  await expect(rows.first()).toContainText("@forms/*");
  await expect(queue).toBeVisible();
});

test("/renovate opens groups and their updates from the keyboard", async ({
  page,
}) => {
  await page.setViewportSize(DESKTOP);
  const { queue, rows } = await openFullSizeQueue(page);
  await page.keyboard.press("j");
  await page.keyboard.press("j");
  await page.keyboard.press("j");
  await expect(rows.nth(2)).toHaveAttribute("aria-current", "true");
  await page.keyboard.press("Enter");

  const summary = queue.getByRole("region", { name: "@telemetry/* summary" });
  await expect(summary).toContainText("7 updates from example/telemetry-js");
  await expect(summary).toContainText("Exporters must be registered");
  const items = queue.getByRole("region", {
    name: "@telemetry/* included items",
  });
  await expect(items.getByRole("listitem")).toHaveCount(5);
  await items.getByRole("button", { name: "Show all 7" }).click();
  await expect(items.getByRole("listitem")).toHaveCount(7);

  const web = items.getByRole("button", { name: /@telemetry\/web/u });
  await web.focus();
  await page.keyboard.press("Enter");
  await expect(web).toHaveAttribute("aria-expanded", "true");
  const assessment = queue.getByRole("region", {
    name: "@telemetry/web assessment",
  });
  await expect(assessment).toContainText("packages/service-001/package.json");
  await expect(
    assessment.getByRole("region", { name: "Release-note evidence" }),
  ).toContainText("The SDK setup changes in this major version.");

  // `e` opens the rest of the rows, then closes every one.
  const open = queue.getByRole("button", { name: /^Collapse details for/u });
  await page.keyboard.press("e");
  await expect(open).toHaveCount(25);
  // Rows that a sort or filter keeps stay open.
  await page.getByLabel("Sort", { exact: true }).selectOption("name");
  await expect(open).toHaveCount(25);
  await page.getByRole("button", { name: "Collapse all" }).focus();
  await page.keyboard.press("e");
  await expect(open).toHaveCount(0);
});

test("/renovate tells unavailable data from an empty queue", async ({
  page,
}) => {
  let fail = true;
  await routeTrpcProcedure(page, "ops.facet", async ({ fetchUpstream }) => {
    const facet = opsFacetResponseSchema("renovate").parse(
      await fetchUpstream(),
    );
    return fail ? { ...facet, data: null } : facet;
  });
  await gotoLoadedPage(page, "/renovate");
  await expect(page.getByRole("alert")).toContainText(
    "Pending updates are unknown.",
  );
  await expect(page.getByRole("radio", { name: /^All/u })).toHaveCount(0);
  fail = false;
  await page.getByRole("button", { name: "Retry" }).click();
  await expect(
    page.getByRole("table", { name: "Grouped Renovate update queue" }),
  ).toBeVisible();
});

test("/renovate fits a phone with long names and open groups", async ({
  page,
}) => {
  await page.setViewportSize(PHONE);
  const { queue } = await openFullSizeQueue(page);
  // Keyboard help and bulk opening are for wide screens.
  await expect(page.getByRole("button", { name: "Expand all" })).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "Keyboard shortcuts" }),
  ).toHaveCount(0);
  await expect(page.getByRole("combobox")).toHaveCount(1);
  await page.getByRole("button", { name: "Filters", exact: true }).click();
  await page.getByRole("combobox", { name: "Ecosystem" }).selectOption("npm");
  await page.keyboard.press("Escape");
  await expect(
    page.getByRole("button", { name: "Filters (1)", exact: true }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Clear filters" }).click();
  await page
    .getByRole("searchbox", { name: "Filter updates" })
    .fill("very-long-monorepo");
  await queue
    .getByRole("button", { name: `Expand details for ${LONG_UPDATE_NAME}` })
    .click();
  await queue
    .getByRole("region", { name: /included items$/u })
    .getByRole("button")
    .first()
    .click();
  await expect(
    queue.getByRole("region", { name: /assessment$/u }),
  ).toBeVisible();
  expect(await horizontalOverflow(page)).toEqual({ document: 0, main: 0 });
});

for (const viewport of [PHONE, DESKTOP]) {
  for (const colorScheme of ["light", "dark"] as const) {
    test(`/renovate with open groups has no axe violations at ${String(viewport.width)}px in ${colorScheme} mode`, async ({
      page,
    }) => {
      await page.emulateMedia({ colorScheme });
      await page.setViewportSize(viewport);
      const { queue } = await openFullSizeQueue(
        page,
        "/renovate?expand=forum-security-4100,%40telemetry%2Fweb",
      );
      await expect(
        queue.getByRole("region", { name: /assessment$/u }),
      ).toHaveCount(2);
      expect(await violations(page)).toEqual([]);
      expect(await horizontalOverflow(page)).toEqual({ document: 0, main: 0 });
    });
  }
}

/** The ranked table that `/renovate` keeps for when its grouping flag is off. */
async function useRankedRenovateView(page: Page): Promise<void> {
  await routeTrpcProcedure(page, "ops.renovateView", () => ({
    grouped: false,
  }));
}

test("/renovate shows scan health, release-note evidence, and dependency history", async ({
  page,
}) => {
  await page.setViewportSize(DESKTOP);
  await useRankedRenovateView(page);
  await page.goto("/renovate");
  await expect(page).toHaveTitle("Renovate · Hub");
  await expect(
    page.getByRole("heading", { level: 1, name: "Renovate" }),
  ).toBeVisible();
  await expect(
    page.getByRole("region", { name: "Scan failure" }),
  ).toContainText("The CLI lookup timed out.");
  await expect(page.locator(".chart-panel canvas")).toHaveCount(3);

  const queue = page.getByRole("table", { name: "Ranked dependency updates" });
  await queue
    .getByRole("button", { name: "Expand details for hono" })
    .press("Space");
  const drawer = queue.getByRole("region", { name: "Release-note evidence" });
  await expect(drawer).toContainText("4.12.18 → 4.13.0");
  await expect(drawer).toContainText("Deployed 4.12.15");
  await expect(drawer).toContainText(
    "Custom streaming adapters must pass an abort signal.",
  );
  await expect(
    drawer.getByRole("link", { name: "Hono v4.13 release post" }),
  ).toBeVisible();

  await page
    .getByText("Excluded and deprecated dependencies", { exact: false })
    .click();
  await expect(
    page.getByRole("region", { name: "Repository exclusions" }),
  ).toContainText("The Corretto rule owns this pin.");

  await page.getByText("Recent merges", { exact: false }).click();
  await expect(
    page.getByRole("table", {
      name: "Recently merged dependency pull requests",
    }),
  ).toContainText("#4805");
});

test("/renovate preserves saved summaries with unverified coverage", async ({
  page,
}) => {
  await routeTrpcProcedure(page, "ops.facet", async ({ fetchUpstream }) => {
    const facet = opsFacetResponseSchema("renovate").parse(
      await fetchUpstream(),
    );
    const data = facet.data;
    const hono = data?.enrichmentByCandidate?.["Hono"]?.[0];
    if (data == null || hono?.delta === undefined)
      throw new Error("Missing Hono evidence");
    return {
      ...facet,
      data: {
        ...data,
        enrichmentByCandidate: {
          ...data.enrichmentByCandidate,
          Hono: [
            { ...hono, delta: { ...hono.delta, evidenceComplete: undefined } },
          ],
        },
      },
    };
  });

  await page.goto("/renovate?expand=Hono");
  const drawer = page.getByRole("region", { name: "Release-note evidence" });
  await expect(drawer).toContainText(
    "Showing a saved summary. Release-note coverage is unverified.",
  );
  await expect(drawer).toContainText(
    "Custom streaming adapters must pass an abort signal.",
  );
  await expect(
    drawer.getByRole("link", { name: "Hono v4.13 release post" }),
  ).toBeVisible();
  await expect(drawer).not.toContainText("Complete · Official post");

  await page.getByRole("button", { name: "Filters", exact: true }).click();
  await page
    .getByRole("combobox", { name: "Evidence" })
    .selectOption("partial");
  await page.keyboard.press("Escape");
  await expect(
    page.getByRole("button", { name: "Collapse details for hono" }),
  ).toBeVisible();
});

test("/renovate ranks tracked updates and filters by effective effort and execution", async ({
  page,
}) => {
  await useRankedRenovateView(page);
  await page.goto("/renovate");
  const queue = page.getByRole("table", { name: "Ranked dependency updates" });
  const rows = queue.locator("tbody tr");
  const honoMajor = queue.getByText("4.12.18 → 5.0.0", { exact: true });
  await expect(rows).toHaveCount(6);
  await expect(rows.first()).toContainText("hono");
  await expect(rows.first()).toContainText("4.12.18 → 4.13.0");
  await expect(honoMajor).toHaveCount(0);
  await expect(queue.getByRole("link", { name: "PR #5165" })).toBeVisible();
  await expect(page.getByText("Partial lookup", { exact: true })).toBeVisible();

  await queue.getByRole("button", { name: "Expand details for hono" }).click();
  await expect(queue.getByText("packages/golink/package.json")).toBeVisible();
  await expect(honoMajor).toBeVisible();
  await expect(queue).toContainText("Baking");
  await expect(
    queue.getByRole("link", { name: "github.com/honojs/hono/releases" }),
  ).toBeVisible();

  await page.getByLabel("Effort", { exact: true }).selectOption("l");
  await expect(rows).toHaveCount(2);
  await expect(queue).toContainText("@prisma/client");
  await expect(queue).toContainText("Blocked");

  await page.getByLabel("Effort", { exact: true }).selectOption("all");
  await page.getByLabel("Status", { exact: true }).selectOption("published");
  await expect(rows).toHaveCount(1);
  await expect(queue.getByRole("link", { name: "PR #5007" })).toBeVisible();
});
