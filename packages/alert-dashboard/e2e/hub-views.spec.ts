import { expect, test } from "@playwright/test";

import { opsFacetResponseSchema } from "#shared/ops-schema";
import { readAnalyticsSiteCount } from "#test-fixtures/analytics-sites-registry";

import {
  DESKTOP,
  expectPagesFitViewport,
  gotoLoadedPage,
  PHONE,
  violations,
} from "./helpers.ts";

test("/renovate shows scan health, release-note evidence, and dependency history", async ({
  page,
}) => {
  await page.setViewportSize(DESKTOP);
  await page.goto("/renovate");
  await expect(page).toHaveTitle("Renovate · Hub");
  await expect(
    page.getByRole("heading", { level: 1, name: "Renovate" }),
  ).toBeVisible();
  await expect(
    page.getByRole("region", { name: "Scan failure" }),
  ).toContainText("The CLI lookup timed out.");
  await expect(page.locator(".chart-panel canvas")).toHaveCount(3);

  const queue = page.getByRole("table", {
    name: "Ranked dependency updates",
  });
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
  await page.route("**/api/v1/ops/facets/renovate", async (route) => {
    const response = await route.fetch();
    const facet = opsFacetResponseSchema("renovate").parse(
      await response.json(),
    );
    const data = facet.data;
    const hono = data?.enrichmentByCandidate?.["Hono"]?.[0];
    if (data == null || hono?.delta === undefined) {
      throw new Error("Missing Hono evidence");
    }
    await route.fulfill({
      response,
      json: {
        ...facet,
        data: {
          ...data,
          enrichmentByCandidate: {
            ...data.enrichmentByCandidate,
            Hono: [
              {
                ...hono,
                delta: { ...hono.delta, evidenceComplete: undefined },
              },
            ],
          },
        },
      },
    });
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

  await page
    .getByRole("combobox", { name: "Evidence" })
    .selectOption("partial");
  await expect(
    page.getByRole("button", { name: "Expand details for hono" }),
  ).toBeVisible();
});

test("/renovate ranks tracked updates and filters by effective effort and execution", async ({
  page,
}) => {
  await page.goto("/renovate");
  const queue = page.getByRole("table", { name: "Ranked dependency updates" });
  const rows = queue.locator("tbody tr");
  await expect(rows).toHaveCount(6);
  await expect(rows.first()).toContainText("hono");
  await expect(rows.first()).toContainText("4.12.18 → 4.13.0");
  await expect(queue).not.toContainText("4.12.18 → 5.0.0");
  await expect(queue.getByRole("link", { name: "PR #5165" })).toBeVisible();
  await expect(page.getByText("Partial lookup", { exact: true })).toBeVisible();

  await queue.getByRole("button", { name: "Expand details for hono" }).click();
  await expect(queue.getByText("packages/golink/package.json")).toBeVisible();
  await expect(
    queue.getByText("4.12.18 → 5.0.0", { exact: true }),
  ).toBeVisible();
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
