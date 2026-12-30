import { Temporal } from "@js-temporal/polyfill";
import { expect, test, type Page } from "@playwright/test";
import { figure, routeTrpcProcedure } from "./helpers.ts";

import {
  volumeSnapshotResponse,
  type VolumeVariant,
} from "#test-fixtures/ops-snapshot-volume";

/**
 * Regression guard for page length at production volume. The web server
 * serves the small fixture, so each test fulfils the snapshot request with
 * the volume fixture instead, with every signal marked new so the "New since
 * last visit" list is as long as it can be.
 */
const VARIANTS: readonly VolumeVariant[] = ["per-update", "aggregate"];

const VIEWPORTS = {
  desktop: { width: 1280, height: 800 },
  phone: { width: 375, height: 812 },
} as const;
type ViewportName = keyof typeof VIEWPORTS;

type PageBudget = {
  readonly path: string;
  readonly heading: string;
  readonly readySelector?: string;
  /** Upper bounds on `scrollHeight`, in px. */
  readonly maxHeight: Record<ViewportName, number>;
  /**
   * Optional upper bound on `scrollHeight` excluding a named landmark region,
   * preserving the prior budget for pre-existing content alongside `maxHeight`.
   */
  readonly maxHeightWithoutRegion?: {
    readonly name: string;
    readonly limit: Record<ViewportName, number>;
  };
  /** Upper bounds on how far down the Trends charts start, in px. */
  readonly maxTrendsTop?: Record<ViewportName, number>;
};

/**
 * Height bounds are about 1.5x the heights measured with grouped, capped
 * lists (1.25x for /maintenance, whose uncapped height was only 4769 / 9339)
 * (per-update / aggregate, desktop then phone):
 *
 *   /             1835 / 1894   2997 / 3103
 *   /flow         2399 / 2632   4354 / 4586
 *   /maintenance  3543 / 2953   7363 / 6009
 *   /ai           2311 / 2311   4443 / 4443
 *   /reports      2822 / 2822   6896 / 6896
 *
 * Before lists were capped, /flow (then /delivery) was 9284px at desktop
 * width on the same fixture (16295px on a phone). Home's lists were then on
 * /overview, which was 11842px (22908px on a phone), and 3221 / 2539
 * (6456 / 5956) once capped.
 *
 * The section pages put their summaries and charts above their signal lists,
 * so the Trends heading starts at 476 on /flow and 756 on /maintenance at
 * desktop width (725 and 1447 on a phone) in both variants; the bounds are
 * about 1.5x that. With the lists first it started at 1379 / 1551 on /flow
 * (2696 / 2928 on a phone) and at 2999 on /maintenance; before lists were
 * capped, at 8479 on /flow (14821 on a phone).
 *
 * /ai was 2991 at desktop width (4640 on a phone) while its quota windows
 * were a list of one tall row each beside a short spend panel.
 *
 * Re-measured once signal lists became tables under severity headings and
 * Home's areas became a table (per-update / aggregate, desktop then phone):
 *
 *   /             2000 / 2018   2456 / 2624
 *   /flow         2883 / 3095   5112 / 5328
 *   /maintenance  3055 / 2481   6140 / 5222
 *   /ai           2325 / 2325   4935 / 4935
 *
 * with Trends at 375 on /flow and 650 on /maintenance at desktop width (597
 * and 1214 on a phone). A bound only ever tightens: each is the smaller of
 * its earlier value and the rule's multiple of the new height, so the
 * desktop / and /flow and the phone /flow and /ai bounds are unchanged.
 *
 * Re-measured once Hub's last legacy styles were removed (per-update /
 * aggregate, desktop then phone):
 *
 *   /             2000 / 2018   2456 / 2606
 *   /flow         2718 / 2930   5032 / 5249
 *   /maintenance  3055 / 2481   6104 / 5204
 *   /ai           2325 / 2325   4935 / 4935
 *
 * with Trends at 375 on /flow and 650 on /maintenance at desktop width (597
 * and 1214 on a phone); the same rule tightened the phone /, both
 * /maintenance, the desktop /ai and the /flow and phone /maintenance Trends
 * bounds.
 *
 * After TrackerHomeCard was added to Hub Home, phone / measured 4331 / 4480
 * (desktop / remained under 2850); phone / budget raised to 5000.
 * After the Homelab Periodic Table (#7751) was added to Hub Home, desktop /
 * measured 3463 / 3508 and phone / measured 5730 / 5866; budgets raised to
 * 3900 desktop and 6500 phone.
 */
const PAGES: readonly PageBudget[] = [
  {
    path: "/",
    heading: "Home",
    maxHeight: { desktop: 3900, phone: 6500 },
    maxHeightWithoutRegion: {
      name: "Homelab Periodic Table",
      limit: { desktop: 2850, phone: 5000 },
    },
  },
  {
    path: "/flow",
    heading: "Flow",
    maxHeight: { desktop: 3900, phone: 6800 },
    maxTrendsTop: { desktop: 560, phone: 895 },
  },
  {
    path: "/maintenance",
    heading: "Maintenance",
    maxHeight: { desktop: 3800, phone: 7600 },
    maxTrendsTop: { desktop: 975, phone: 1820 },
  },
  {
    // The reported usage closes the LLM Console's Spend page, whose gateway
    // reports do not grow with the snapshot. Measured 5709 and 10761.
    path: "/ai",
    heading: "Spend & Credits",
    maxHeight: { desktop: 6300, phone: 11_900 },
  },
  {
    path: "/reports",
    heading: "Reports",
    readySelector: ".rep-schedule-row",
    maxHeight: { desktop: 4250, phone: 10_350 },
  },
];

/**
 * How far down Home its Areas table may start at desktop width, so it opens
 * on the first screen. Measured 254 in both variants once the header bar
 * held the attention filter and the headline figures became one strip (397
 * as a grid of cards under a tall heading); about 1.5x that. On /overview
 * the same grid started at 2747 once lists were capped.
 */
const MAX_AREAS_TOP = 380;

async function serveVolume(page: Page, variant: VolumeVariant): Promise<void> {
  const snapshot = volumeSnapshotResponse(
    Temporal.Now.instant().toString(),
    variant,
  );
  const payload = {
    ...snapshot,
    newSignalIds: snapshot.sections.flatMap((section) =>
      section.signals.map((signal) => signal.id),
    ),
  };
  await routeTrpcProcedure(page, "ops.snapshot", () => payload);
}

async function open(page: Page, budget: PageBudget): Promise<void> {
  await page.goto(budget.path);
  await expect(
    page.getByRole("heading", { level: 1, name: budget.heading }),
  ).toBeVisible();
  await expect(
    page.locator(budget.readySelector ?? ".signal").first(),
  ).toBeVisible();
  if (budget.maxHeightWithoutRegion !== undefined) {
    await expect(
      page.getByRole("region", { name: budget.maxHeightWithoutRegion.name }),
    ).toBeVisible();
  }
  if (budget.maxTrendsTop !== undefined) {
    await expect(page.getByRole("heading", { name: "Trends" })).toBeVisible();
  }
  // Measure after chart placeholders and font metrics settle. The live
  // EventSource may keep a connection open throughout the check.
  await expect(page.locator(".chart-placeholder[aria-busy=true]")).toHaveCount(
    0,
  );
  await page.evaluate(async () => {
    await globalThis.document.fonts.ready;
  });
}

function documentSize(page: Page): Promise<{
  scrollHeight: number;
  scrollWidth: number;
  clientWidth: number;
}> {
  return page.evaluate(() => ({
    scrollHeight: globalThis.document.documentElement.scrollHeight,
    scrollWidth: globalThis.document.documentElement.scrollWidth,
    clientWidth: globalThis.document.documentElement.clientWidth,
  }));
}

for (const variant of VARIANTS) {
  for (const viewportName of ["desktop", "phone"] as const) {
    test(`${variant} pages stay short at ${viewportName} width`, async ({
      page,
    }) => {
      await page.setViewportSize(VIEWPORTS[viewportName]);
      await serveVolume(page, variant);
      for (const budget of PAGES) {
        await test.step(budget.path, async () => {
          await open(page, budget);
          const size = await documentSize(page);
          expect(size.scrollHeight).toBeLessThan(
            budget.maxHeight[viewportName],
          );
          if (budget.maxHeightWithoutRegion !== undefined) {
            const region = await page
              .getByRole("region", { name: budget.maxHeightWithoutRegion.name })
              .boundingBox();
            expect(region).not.toBeNull();
            expect(size.scrollHeight - (region?.height ?? 0)).toBeLessThan(
              budget.maxHeightWithoutRegion.limit[viewportName],
            );
          }
          expect(size.scrollWidth).toBeLessThanOrEqual(size.clientWidth);
          if (budget.maxTrendsTop !== undefined) {
            const trends = await page
              .getByRole("heading", { name: "Trends" })
              .boundingBox();
            expect(trends?.y).toBeLessThan(budget.maxTrendsTop[viewportName]);
          }
        });
      }
    });
  }
}

for (const variant of VARIANTS) {
  test(`${variant} Home shows where things are wrong on its first screen`, async ({
    page,
  }) => {
    await page.setViewportSize(VIEWPORTS.desktop);
    await serveVolume(page, variant);
    await page.goto("/");
    const areas = page.getByRole("region", { name: "Areas" });
    await expect(
      areas
        .getByRole("table", { name: "Areas" })
        .locator("tbody")
        .getByRole("row"),
    ).toHaveCount(9);
    const box = await areas.boundingBox();
    expect(box?.y).toBeLessThan(MAX_AREAS_TOP);
    // The count metric is `ok` in one variant and `error` in the other; a
    // critical alert fires in both, so the tile is an error in both.
    const firing = figure(page.getByLabel("At a glance"), "Firing alerts");
    await expect(firing).toHaveAttribute("data-sev", "error");
    await expect(firing).toContainText("Error");
  });
}

function attentionPanel(page: Page) {
  return page.getByRole("region", { name: "Needs attention" });
}

/** The header bar's tabs that filter "Needs attention". */
function attentionFilter(page: Page) {
  return page.getByRole("radiogroup", { name: "Needs attention filter" });
}

/** The list's entries: signal rows and same-kind group rows, not members. */
function attentionEntries(page: Page) {
  return attentionPanel(page)
    .getByRole("table", { name: "Needs attention" })
    .locator("tr[data-entry]");
}

/** The member rows (and their toggle row) a group row has opened. */
function groupMembers(page: Page, groupId: string | null) {
  if (groupId === null) throw new Error("the group row has no data-group");
  return attentionPanel(page).locator(`tr[data-member-of="${groupId}"]`);
}

test("per-update: Renovate approvals collapse into one expandable row", async ({
  page,
}) => {
  await page.setViewportSize(VIEWPORTS.desktop);
  await serveVolume(page, "per-update");
  await page.goto("/?show=waiting");
  const waiting = attentionPanel(page);
  const filter = attentionFilter(page).getByRole("radio", {
    name: /^Waiting on you/u,
  });
  await expect(filter).toHaveAttribute("aria-checked", "true");
  await expect(filter).toContainText("123");

  // 123 signals are 24 entries, and the list shows the eight worst.
  const entries = attentionEntries(page);
  await expect(entries).toHaveCount(8);
  const showAll = waiting.getByRole("button", { name: "Show 16 more" });
  await expect(showAll).toHaveAttribute("aria-expanded", "false");
  await showAll.click();
  await expect(entries).toHaveCount(24);
  const showFewer = waiting.getByRole("button", { name: "Show fewer" });
  await expect(showFewer).toHaveAttribute("aria-expanded", "true");
  // The button names the list it controls.
  await expect(
    entries.first().locator("xpath=ancestor::table"),
  ).toHaveAttribute(
    "id",
    (await showFewer.getAttribute("aria-controls")) ?? "missing",
  );

  // The approvals are informational, so their row ranks below the warnings.
  const group = waiting.locator(".signal-group");
  await expect(group).toHaveCount(1);
  // The group's row; its title is the disclosure button.
  const summary = group;
  const toggle = group.getByRole("button", {
    name: /^100 Renovate updates awaiting approval/u,
  });
  const members = groupMembers(page, await group.getAttribute("data-group"));
  await expect(summary).toContainText("100 Renovate updates awaiting approval");
  await expect(summary).toContainText("Info");
  await expect(summary).toContainText("100 new");
  await expect(summary.getByRole("link")).toHaveCount(0);
  await expect(members.and(page.locator(".signal"))).toHaveCount(0);

  // The disclosure is keyboard operable and mounts its members on open.
  await toggle.focus();
  await page.keyboard.press("Enter");
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  await expect(members.and(page.locator(".signal"))).toHaveCount(25);
  await expect(members.and(page.locator(".signal")).first()).toContainText(
    "chore(deps): update dependency",
  );
  await members.getByRole("button", { name: "Show 75 more" }).click();
  await expect(members.and(page.locator(".signal"))).toHaveCount(100);
  await members.getByRole("button", { name: "Show fewer" }).click();
  await expect(members.and(page.locator(".signal"))).toHaveCount(25);
  await toggle.click();
  await expect(members.and(page.locator(".signal"))).toHaveCount(0);

  await showFewer.click();
  await expect(entries).toHaveCount(8);
  await expect(
    waiting.getByRole("button", { name: "Show 16 more" }),
  ).toHaveAttribute("aria-expanded", "false");
});

test("aggregate: one failed-restores group leads the waiting list", async ({
  page,
}) => {
  await page.setViewportSize(VIEWPORTS.phone);
  await serveVolume(page, "aggregate");
  await page.goto("/?show=waiting");
  const entries = attentionEntries(page);
  const restores = entries.first();
  await expect(restores).toHaveClass("signal-group");
  // The group's row is its summary; its title is the disclosure button.
  await expect(restores).toContainText("10 failed Velero restores");
  await expect(restores).toContainText("Warning");
  await expect(restores).toContainText(/oldest \d+d ago/u);
  await restores
    .getByRole("button", { name: /^10 failed Velero restores/u })
    .click();
  // Ten members is under the group's own cap, so there is no second toggle.
  const members = groupMembers(page, await restores.getAttribute("data-group"));
  await expect(members.and(page.locator(".signal"))).toHaveCount(10);
  await expect(members.getByRole("button")).toHaveCount(0);
  const size = await documentSize(page);
  expect(size.scrollWidth).toBeLessThanOrEqual(size.clientWidth);
});

function quotaTable(page: Page) {
  return page.getByRole("table", { name: /^Subscription quota/u });
}

function quotaRow(page: Page, meterName: string) {
  return quotaTable(page)
    .getByRole("row")
    .filter({ has: page.getByRole("meter", { name: meterName, exact: true }) });
}

test("aggregate: a quota window that has reset is informational, not an error", async ({
  page,
}) => {
  await page.setViewportSize(VIEWPORTS.desktop);
  await serveVolume(page, "aggregate");
  await page.goto("/ai");
  await expect(quotaTable(page).locator("tbody")).toHaveCount(5);
  await expect(quotaTable(page).getByRole("meter")).toHaveCount(15);
  await expect(quotaRow(page, "Antigravity Gemini 5h quota used")).toHaveCount(
    1,
  );
  await expect(
    quotaRow(page, "Antigravity Gemini Weekly quota used"),
  ).toHaveCount(1);
  await expect(
    quotaRow(page, "Antigravity Third-party Weekly quota used"),
  ).toHaveCount(1);

  // Its last reading was 100%, and its reset time has passed.
  const reset = quotaRow(page, "Claude Code 5-hour quota used");
  await expect(reset).toContainText("reset · was 100%");
  await expect(reset).toContainText("awaiting new reading");
  await expect(reset).toHaveAttribute("data-sev", "info");
  await expect(reset).not.toHaveAttribute("data-sev", "error");
  await expect(reset).toContainText("Info");
  const meter = reset.getByRole("meter");
  await expect(meter).toHaveAttribute("data-reset", "");
  await expect(meter).not.toHaveAttribute("data-sev", "error");
  await expect(meter).toHaveAttribute("aria-valuetext", "reset · was 100%");

  // 91% used but resetting within the hour or so: capped, and still live.
  const soon = quotaRow(page, "Antigravity Third-party 5h quota used");
  await expect(soon).toHaveAttribute("data-sev", "info");
  await expect(soon).not.toHaveAttribute("data-reset");
  await expect(soon).toContainText("91%");
  await expect(soon).toContainText("resets in 1h");
  await expect(soon.getByRole("meter")).toHaveAttribute("data-sev", "info");

  // 97% with days to go stays informational in the fixed collector:
  // subscription quotas never escalate to operational alerts.
  const full = quotaRow(page, "Claude Code Weekly Opus quota used");
  await expect(full).toHaveAttribute("data-sev", "info");
  await expect(full).toContainText("Info");
});

test("per-update: a reset quota window keeps the severity the collector reports", async ({
  page,
}) => {
  await page.setViewportSize(VIEWPORTS.desktop);
  await serveVolume(page, "per-update");
  await page.goto("/ai");
  // Today's collector still calls the window an error; the page does not
  // overrule it, though its reset time shows the reading is the last one.
  const reset = quotaRow(page, "Claude Code 5-hour quota used");
  await expect(reset).toHaveAttribute("data-sev", "error");
  await expect(reset).toContainText("Error");
  await expect(reset).toContainText("reset · was 100%");
  await expect(reset.getByRole("meter")).toHaveAttribute("data-sev", "error");
  const soon = quotaRow(page, "Antigravity Third-party 5h quota used");
  await expect(soon).toHaveAttribute("data-sev", "warning");
  await expect(soon).toContainText("91%");
});

test("Spend ranks tools by API-equivalent spend with a total", async ({
  page,
}) => {
  await page.setViewportSize(VIEWPORTS.desktop);
  await serveVolume(page, "aggregate");
  await page.goto("/ai");
  const tools = page.getByRole("table", { name: "Usage by tool" });
  await expect(tools.locator("tbody th")).toHaveText([
    "Claude",
    "Codex",
    "Antigravity",
    "Grok",
    "Muse",
  ]);
  await expect(tools.locator("tfoot td")).toHaveText("$690.01");
  // What is left is the provider-billed signal, in one list.
  const other = page.getByRole("region", { name: /^Other signals/u });
  await expect(other.locator(".signal")).toHaveCount(1);
});

test("alerts are never collapsed", async ({ page }) => {
  await page.setViewportSize(VIEWPORTS.desktop);
  await serveVolume(page, "per-update");
  await page.goto("/");
  const attention = attentionPanel(page);
  await expect(
    attentionFilter(page).getByRole("radio", { name: /^All/u }),
  ).toContainText("142");
  // 142 signals are 43 entries: the 100 approvals are one row, and each of
  // the other 42 signals, every alert among them, keeps a row of its own.
  await attention.getByRole("button", { name: "Show 35 more" }).click();
  await expect(attention.locator(".signal")).toHaveCount(42);
  const groups = attention.locator(".signal-group");
  await expect(groups).toHaveCount(1);
  // The group's row is its summary.
  await expect(groups).toContainText("100 Renovate updates awaiting approval");
  for (const title of [
    "torvalds has under 5% memory available",
    "Scout Riot API error rate is above 5%",
    "PVC media/plex-config is 87% full",
  ])
    await expect(attention.locator(".signal", { hasText: title })).toHaveCount(
      1,
    );
});
