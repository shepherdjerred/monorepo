import { expect, test } from "@playwright/test";

import { readAnalyticsSiteCount } from "#test-fixtures/analytics-sites-registry";

import {
  DESKTOP,
  expectPagesFitViewport,
  gotoLoadedPage,
  PHONE,
  violations,
} from "./helpers.ts";

test("/product renders the Analytics sites table with sparklines, funnels, and charts", async ({
  page,
}) => {
  await page.setViewportSize(DESKTOP);
  await page.goto("/product");
  await expect(page).toHaveTitle("Product · Hub");
  await expect(
    page.getByRole("heading", { level: 1, name: "Product" }),
  ).toBeVisible();

  await expect(page.locator(".chart-panel canvas")).toHaveCount(6);
  await expect(
    page.getByRole("article", { name: "Scout Discord onboarding" }),
  ).toBeVisible();
  await expect(
    page.getByRole("article", { name: "The Storm player activation" }),
  ).toBeVisible();

  const siteCount = await readAnalyticsSiteCount();
  const initialRowCount = Math.min(siteCount, 20);
  const sitesSection = page.getByRole("region", {
    name: "Site traffic & Core Web Vitals",
  });
  const sitesTable = sitesSection.getByRole("table", {
    name: "Analytics sites traffic and Core Web Vitals",
  });
  const rows = sitesTable.locator("tbody tr");
  await expect(rows).toHaveCount(initialRowCount);
  await expect(sitesTable.locator("tbody svg.ui-sparkline")).toHaveCount(
    initialRowCount,
  );
  if (siteCount > initialRowCount) {
    await sitesSection.getByRole("button", { name: "Show all" }).click();
    await expect(rows).toHaveCount(siteCount);
    await expect(sitesTable.locator("tbody svg.ui-sparkline")).toHaveCount(
      siteCount,
    );
  }
  await expect(sitesTable).toContainText("sjer.red");
  await expect(sitesTable).toContainText("scout.sjer.red");
});

test("/cluster renders Nodes, Workloads retained toggle, Databases, and Storage NVMe/ZFS tabs", async ({
  page,
}) => {
  await page.setViewportSize(DESKTOP);
  await page.goto("/cluster");
  await expect(page).toHaveTitle("Cluster · Hub");
  await expect(
    page.getByRole("heading", { level: 1, name: "Cluster" }),
  ).toBeVisible();

  await expect(page.getByRole("heading", { name: "torvalds" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "liskov" })).toBeVisible();
  await expect(page.locator(".chart-panel canvas")).toHaveCount(5);

  await page.getByRole("radio", { name: "Workloads" }).click();
  await expect(page).toHaveURL(/tab=workloads/u);
  await expect(page.locator(".platform-toolbar-meta")).toContainText(
    "Degraded workloads",
  );
  const workloadsTable = page.getByRole("table", {
    name: "Kubernetes workloads",
  });
  await expect(workloadsTable.locator("tbody tr")).toHaveCount(2);
  await expect(workloadsTable).not.toContainText("temporal-ops-worker-v42");

  const retainedToggle = page.getByRole("button", {
    name: /Include retained pools/u,
  });
  await expect(retainedToggle).toHaveAttribute("aria-pressed", "false");
  await retainedToggle.click();
  await expect(page).toHaveURL(/retained=1/u);
  await expect(retainedToggle).toHaveAttribute("aria-pressed", "true");
  await expect(workloadsTable.locator("tbody tr")).toHaveCount(3);
  await expect(workloadsTable).toContainText("temporal-ops-worker-v42");

  await page.getByRole("radio", { name: "Databases" }).click();
  await expect(page).toHaveURL(/tab=databases/u);
  const dbTable = page.getByRole("table", {
    name: "PostgreSQL and MariaDB clusters",
  });
  await expect(dbTable).toContainText("delivery-postgresql");

  await page.getByRole("radio", { name: "Storage, ZFS & NVMe" }).click();
  await expect(page).toHaveURL(/tab=storage/u);
  await expect(
    page.getByRole("heading", { name: "torvalds/nvme0n1" }),
  ).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "liskov/nvme0n1" }),
  ).toBeVisible();
  await expect(
    page.getByRole("table", { name: "ZFS pools by node" }),
  ).toContainText("torvalds/zfspv-pool-nvme");
});

test("/monorepo, /flow enrichment, and /the-storm render rich Hub 2.0 views", async ({
  page,
}) => {
  await page.setViewportSize(DESKTOP);
  await page.goto("/monorepo");
  await expect(page).toHaveTitle("Monorepo · Hub");
  await expect(
    page.getByRole("heading", { level: 1, name: "Monorepo" }),
  ).toBeVisible();
  await expect(
    page.getByRole("table", {
      name: "Expensive and cache-missing Turborepo tasks",
    }),
  ).toContainText("@shepherdjerred/homelab#test");
  await expect(
    page.getByRole("table", { name: "Monorepo workspace packages" }),
  ).toContainText("@shepherdjerred/alert-dashboard");

  await page.goto("/flow");
  const enrichment = page.getByRole("region", {
    name: "Stacks and coordination",
  });
  await expect(enrichment).toBeVisible();
  await expect(enrichment).toContainText("git-spice PR stacks");
  await expect(enrichment).toContainText("FM-42");

  await page.goto("/the-storm");
  await expect(page).toHaveTitle("The Storm · Hub");
  await expect(
    page.getByRole("heading", { level: 1, name: "The Storm" }),
  ).toBeVisible();
  await expect(
    page.getByRole("list", { name: "Storm services" }).getByRole("listitem"),
  ).toHaveCount(3);
  await expect(page.getByText("ts-mc.net").first()).toBeVisible();
  await expect(page.locator(".chart-panel canvas")).toHaveCount(4);
});

test("deep /services/:id views render StatusMatrix, facet tables, and alias redirects", async ({
  page,
}) => {
  await page.setViewportSize(DESKTOP);

  await page.goto("/services/cloudflare");
  await expect(page).toHaveURL(/\/services\/networking$/u);
  const cfMatrix = page.getByRole("table", {
    name: "Domain DNS, email & TLS baseline",
  });
  await expect(cfMatrix).toContainText("sjer.red");
  await expect(cfMatrix).toContainText("betterskillcapped.com");
  await expect(
    page.getByRole("table", { name: "Tailnet devices" }),
  ).toContainText("torvalds");
  await expect(
    page.getByRole("heading", { name: "What changed" }),
  ).toBeVisible();

  await page.goto("/services/flags");
  const flagsMatrix = page.getByRole("table", {
    name: "Flags namespace sync status across prod and beta",
  });
  await expect(flagsMatrix).toContainText("Scout for LoL");
  await expect(
    page.getByRole("table", { name: "Managed feature flags inventory" }),
  ).toContainText("scout-experimental-voice-recap");
  // A service that is its own console links to it from the header with Hub return context.
  await expect(
    page.getByRole("main").locator(":scope > header").getByRole("link", {
      name: "Open in Flags",
    }),
  ).toHaveAttribute(
    "href",
    "https://flags.tailnet-1a49.ts.net/?from=hub&returnTo=%2Fservices%2Fflags",
  );

  await page.goto("/services/golink");
  await expect(
    page.getByRole("main").locator(":scope > header").getByRole("link", {
      name: "Open in Go links",
    }),
  ).toHaveAttribute(
    "href",
    "https://go.tailnet-1a49.ts.net/?from=hub&returnTo=%2Fservices%2Fgolink",
  );

  await page.goto("/services/errors");
  await expect(
    page.getByRole("table", { name: "Bugsink projects error summary" }),
  ).toContainText("Scout for LoL");
  await expect(
    page.getByRole("table", { name: "Top unresolved Bugsink issues" }),
  ).toContainText("RiotUpstreamTimeoutError");
  await expect(
    page.getByRole("main").locator(":scope > header").getByRole("link", {
      name: "Open in Errors",
    }),
  ).toHaveAttribute(
    "href",
    "https://errors.tailnet-1a49.ts.net/?from=hub&returnTo=%2Fservices%2Ferrors",
  );

  await page.goto("/services/observability");
  await expect(
    page.getByRole("meter", {
      name: "Prometheus TSDB WAL + blocks (200 GiB cap)",
    }),
  ).toBeVisible();
  await expect(
    page.getByRole("table", { name: "Top cardinality metric names" }),
  ).toContainText("container_cpu_usage_seconds_total");
  await page.getByRole("radio", { name: "Tempo" }).click();
  await expect(
    page.getByRole("table", { name: "Service RED span metrics" }),
  ).toContainText("Scout for LoL");

  await page.goto("/services/temporal");
  await expect(
    page.getByRole("table", { name: "Temporal worker pools" }),
  ).toContainText("temporal-ops-worker");
  await expect(
    page.getByRole("table", { name: "Declarative schedules" }),
  ).toContainText("ops-snapshot");
});

const HUB_PATHS = [
  "/renovate?expand=Hono",
  "/product",
  "/cluster",
  "/cluster?tab=workloads&retained=1",
  "/cluster?tab=storage",
  "/monorepo",
  "/flow",
  "/the-storm",
  "/services/networking",
  "/services/flags",
  "/services/errors",
  "/services/observability",
  "/services/temporal",
] as const;

for (const viewport of [PHONE, DESKTOP]) {
  test(`Hub 2.0 pages fit ${String(viewport.width)}px without horizontal overflow`, async ({
    page,
  }) => {
    await expectPagesFitViewport(page, viewport, HUB_PATHS);
  });
}

for (const colorScheme of ["light", "dark"] as const) {
  for (const path of HUB_PATHS) {
    test(`${path} has zero axe-core WCAG 2.2 AA violations in ${colorScheme} mode`, async ({
      page,
    }) => {
      await page.emulateMedia({ colorScheme });
      await page.setViewportSize(DESKTOP);
      await gotoLoadedPage(page, path);
      expect(await violations(page)).toEqual([]);
    });
  }
}
