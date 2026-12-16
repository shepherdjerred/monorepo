import { AxeBuilder } from "@axe-core/playwright";
import { expect, test } from "@playwright/test";

import {
  DESKTOP,
  horizontalOverflow,
  NAV_LINK_COUNT,
  PHONE,
  violations,
} from "./helpers.ts";

const PRIMARY = { name: "Primary navigation" };

test("the sidebar lists every page under its group", async ({ page }) => {
  await page.setViewportSize(DESKTOP);
  await page.goto("/");
  await expect(page.getByRole("navigation", PRIMARY)).toMatchAriaSnapshot(`
    - navigation "Primary navigation":
      - paragraph: Ops
      - list "Ops":
        - listitem:
          - link "Home":
            - /url: /
        - listitem:
          - link "Cluster":
            - /url: /cluster
        - listitem:
          - link "Services":
            - /url: /services
        - listitem:
          - link "Monorepo":
            - /url: /monorepo
        - listitem:
          - link "Flow":
            - /url: /flow
        - listitem:
          - link "Renovate":
            - /url: /renovate
        - listitem:
          - link "Product":
            - /url: /product
        - listitem:
          - link "AI":
            - /url: /ai
        - listitem:
          - link "Maintenance":
            - /url: /maintenance
        - listitem:
          - link "Review":
            - /url: /review
        - listitem:
          - link "Reports":
            - /url: /reports
        - listitem:
          - link "Traces":
            - /url: /traces
      - paragraph: Alerts
      - list "Alerts":
        - listitem:
          - link "Active":
            - /url: /alerts
        - listitem:
          - link "House":
            - /url: /house
        - listitem:
          - link "History":
            - /url: /history
        - listitem:
          - link "System":
            - /url: /system
        - listitem:
          - link "Incidents":
            - /url: /incidents
      - paragraph: The Storm
      - list "The Storm":
        - listitem:
          - link "Overview":
            - /url: /the-storm
        - listitem:
          - link "Promotion":
            - /url: /promotion
      - paragraph: Security
      - list "Security":
        - listitem:
          - link "Attack surface":
            - /url: /security
        - listitem:
          - link "Findings":
            - /url: /security/findings
  `);
  // The group names label their lists without joining the heading outline.
  await expect(
    page.getByRole("complementary").getByRole("heading"),
  ).toHaveCount(0);
});

// At the shared 30px rows the sidebar's content is 790px tall (3 groups, the
// module registry's pages, switcher, search and theme row), 70px more than a
// 720px window. The sidebar scrolls inside itself; the page does not move.
test("every sidebar link is reachable at 1280px by scrolling the sidebar alone", async ({
  page,
}) => {
  await page.setViewportSize(DESKTOP);
  await page.goto("/");
  await expect(page.locator("main h1")).toHaveText("Home");
  const nav = page.getByRole("navigation", PRIMARY);
  const links = nav.getByRole("link");
  await expect(links).toHaveCount(NAV_LINK_COUNT);
  const sidebar = page.getByRole("complementary", { name: "Hub" });
  const overflow = await sidebar.evaluate((element) => ({
    scrolls: element.scrollHeight > element.clientHeight,
    overflowY: globalThis.getComputedStyle(element).overflowY,
  }));
  expect(["auto", "scroll"]).toContain(overflow.overflowY);
  // The top of the sidebar is on screen without scrolling.
  await expect(
    sidebar.getByRole("button", { name: "Search and commands" }),
  ).toBeInViewport({ ratio: 1 });
  await expect(links.first()).toBeInViewport({ ratio: 1 });
  // Every link can be brought fully into view by scrolling the sidebar, while
  // the platform rail's theme switch stays pinned in view and the document
  // itself never scrolls.
  for (const link of await links.all()) {
    await link.scrollIntoViewIfNeeded();
    // Within a pixel of fully visible: the browser scrolls by whole pixels.
    await expect(link).toBeInViewport({ ratio: 0.95 });
  }
  const rail = page.getByRole("navigation", { name: "Platform consoles" });
  const theme = rail.getByRole("button", { name: /^Theme: / });
  await expect(theme).toBeInViewport({ ratio: 1 });
  expect(await page.evaluate(() => globalThis.scrollY)).toBe(0);
  expect(overflow.scrolls).toBe(true);
});

test("the sidebar sits beside an inset panel, and the document scrolls", async ({
  page,
}) => {
  await page.setViewportSize(DESKTOP);
  await page.goto("/");
  await expect(page.locator("main h1")).toHaveText("Home");
  await expect(
    page.locator(`main:not(.kit-page) [data-kind="loading"]`),
  ).toHaveCount(0);

  const rail = page.getByRole("navigation", { name: "Platform consoles" });
  const railBox = await rail.boundingBox();
  if (railBox === null) throw new Error("the platform rail is not rendered");
  expect(Math.abs(railBox.width - 48)).toBeLessThanOrEqual(1);

  const sidebar = page.getByRole("complementary", { name: "Hub" });
  const side = await sidebar.boundingBox();
  if (side === null) throw new Error("the sidebar is not rendered");
  expect(Math.abs(side.width - 212)).toBeLessThanOrEqual(1);

  // The inset panel is the element that holds the page's content container.
  const panel = page.locator("#content").locator("xpath=..");
  const geometry = await panel.evaluate((element) => {
    const style = globalThis.getComputedStyle(element);
    const box = element.getBoundingClientRect();
    return {
      left: box.left,
      borderWidth: Number.parseFloat(style.borderLeftWidth),
      borderStyle: style.borderLeftStyle,
      borderColor: style.borderLeftColor,
      background: style.backgroundColor,
      pageBackground: globalThis.getComputedStyle(globalThis.document.body)
        .backgroundColor,
      overflowY: style.overflowY,
      scrollHeight: globalThis.document.documentElement.scrollHeight,
      innerHeight: globalThis.innerHeight,
    };
  });
  expect(geometry.left).toBeGreaterThanOrEqual(260);
  expect(geometry.borderWidth).toBeGreaterThanOrEqual(1);
  expect(geometry.borderStyle).toBe("solid");
  expect(geometry.borderColor).not.toBe("rgba(0, 0, 0, 0)");
  expect(geometry.borderColor).not.toBe(geometry.background);
  expect(geometry.background).not.toBe(geometry.pageBackground);
  // The panel never becomes a scroll container: page-height budgets measure
  // the document, so a long page must lengthen the document instead.
  expect(["auto", "scroll"]).not.toContain(geometry.overflowY);
  expect(geometry.scrollHeight).toBeGreaterThan(geometry.innerHeight);
  const panelBox = await panel.boundingBox();
  if (panelBox === null) throw new Error("the panel is not rendered");
  await page.mouse.move(panelBox.x + 200, 300);
  await page.mouse.wheel(0, 600);
  await expect
    .poll(() => page.evaluate(() => globalThis.scrollY))
    .toBeGreaterThan(0);
  // The sidebar stays put while the document scrolls.
  await expect(
    sidebar.getByRole("button", { name: "Search and commands" }),
  ).toBeInViewport({ ratio: 1 });
  const stuck = await sidebar.boundingBox();
  expect(stuck?.y).toBe(0);
});

test("the platform rail opens a directory of the other consoles", async ({
  page,
}) => {
  await page.setViewportSize(DESKTOP);
  await page.goto("/");
  await expect(page.locator("main h1")).toHaveText("Home");
  const rail = page.getByRole("navigation", { name: "Platform consoles" });
  await expect(
    rail.getByRole("link", { name: /^Hub(?:\s+\(.*\))?$/u }),
  ).toHaveAttribute("aria-current", "page");
  const trigger = rail.getByRole("button", { name: /^All \d+ consoles$/u });
  await expect(trigger).toBeInViewport({ ratio: 1 });
  await trigger.click();
  const popover = page.getByRole("dialog", {
    name: "All platform consoles and tools",
  });
  await expect(popover).toBeVisible();
  await expect(
    popover.getByRole("link", { name: "Go links", exact: true }),
  ).toHaveAttribute("href", "https://go.tailnet-1a49.ts.net");
  await expect(
    popover.getByRole("link", { name: "Flags", exact: true }),
  ).toHaveAttribute("href", "https://flags.tailnet-1a49.ts.net");
  await expect(
    popover.getByRole("link", { name: "Hub", exact: true }),
  ).toHaveAttribute("aria-current", "page");
  expect(await violations(new AxeBuilder({ page }))).toEqual([]);
  await page.keyboard.press("Escape");
  await expect(popover).toBeHidden();
  await expect(trigger).toBeFocused();
});

test("the sidebar marks the current page, including its detail pages", async ({
  page,
}) => {
  await page.setViewportSize(DESKTOP);
  await page.goto("/history");
  const nav = page.getByRole("navigation", PRIMARY);
  await expect(nav.getByRole("link", { name: "History" })).toHaveAttribute(
    "aria-current",
    "page",
  );
  await expect(nav.locator('[aria-current="page"]')).toHaveCount(1);

  await page.goto("/services/scout-for-lol");
  await expect(nav.getByRole("link", { name: "Services" })).toHaveAttribute(
    "aria-current",
    "page",
  );
  await expect(nav.locator('[aria-current="page"]')).toHaveCount(1);

  await page.goto("/security/findings");
  await expect(nav.getByRole("link", { name: "Findings" })).toHaveAttribute(
    "aria-current",
    "page",
  );
  await expect(
    nav.getByRole("link", { name: "Attack surface" }),
  ).not.toHaveAttribute("aria-current");
  await expect(nav.locator('[aria-current="page"]')).toHaveCount(1);

  await page.goto("/security/monorepo");
  await expect(
    nav.getByRole("link", { name: "Attack surface" }),
  ).toHaveAttribute("aria-current", "page");
  await expect(nav.getByRole("link", { name: "Findings" })).not.toHaveAttribute(
    "aria-current",
  );
  await expect(nav.locator('[aria-current="page"]')).toHaveCount(1);
});

test("the skip link moves focus to the content without changing the URL", async ({
  page,
}) => {
  await page.setViewportSize(DESKTOP);
  await page.goto("/alerts");
  await expect(page.locator("main h1")).toBeVisible();
  await page.keyboard.press("Tab");
  const skip = page.getByRole("link", { name: "Skip to content" });
  await expect(skip).toBeFocused();
  await expect(skip).toBeInViewport({ ratio: 1 });
  await page.keyboard.press("Enter");
  await expect(page.locator("#content")).toBeFocused();
  await expect(page).toHaveURL(/\/alerts$/u);
});

test("the phone drawer opens from the top bar, traps focus, and closes on Escape", async ({
  page,
}) => {
  await page.setViewportSize(PHONE);
  await page.goto("/");
  await expect(page.locator("main h1")).toHaveText("Home");
  // Closed, the drawer is not mounted and the sidebar is not rendered.
  await expect(page.getByRole("navigation", PRIMARY)).toHaveCount(0);

  const open = page.getByRole("button", { name: "Open navigation" });
  await expect(open).toHaveAttribute("aria-expanded", "false");
  await open.click();
  const drawer = page.getByRole("dialog", { name: "Navigation" });
  await expect(drawer).toBeVisible();
  const drawerNav = drawer.getByRole("navigation", PRIMARY);
  await expect(drawerNav).toBeVisible();
  await expect(page.getByRole("navigation", PRIMARY)).toHaveCount(1);
  await expect(drawerNav.getByRole("link")).toHaveCount(NAV_LINK_COUNT);
  await expect(drawerNav.getByRole("link", { name: "Home" })).toHaveAttribute(
    "aria-current",
    "page",
  );

  // More Tab presses than the drawer has stops: focus wraps inside it.
  for (let press = 0; press < NAV_LINK_COUNT + 16; press += 1) {
    await page.keyboard.press("Tab");
    await expect(
      drawer.locator(":focus"),
      `Tab press ${String(press + 1)}`,
    ).toHaveCount(1);
  }
  await page.keyboard.press("Shift+Tab");
  await expect(drawer.locator(":focus")).toHaveCount(1);

  await page.keyboard.press("Escape");
  await expect(drawer).toBeHidden();
  await expect(open).toBeFocused();
  await expect(page.getByRole("navigation", PRIMARY)).toHaveCount(0);
});

test("a drawer link navigates and closes the drawer", async ({ page }) => {
  await page.setViewportSize(PHONE);
  await page.goto("/");
  await page.getByRole("button", { name: "Open navigation" }).click();
  const drawer = page.getByRole("dialog", { name: "Navigation" });
  await drawer.getByRole("link", { name: "History" }).click();
  await expect(drawer).toBeHidden();
  await expect(page).toHaveURL(/\/history$/u);
  await expect(page).toHaveTitle("History · Hub");

  await page.getByRole("button", { name: "Open navigation" }).click();
  await drawer.getByRole("button", { name: "Close navigation" }).click();
  await expect(drawer).toBeHidden();
  await expect(page).toHaveURL(/\/history$/u);
});

test("the drawer gives way to the sidebar and to the palette", async ({
  page,
}) => {
  await page.setViewportSize(PHONE);
  await page.goto("/");
  const open = page.getByRole("button", { name: "Open navigation" });
  const drawer = page.getByRole("dialog", { name: "Navigation" });

  await open.click();
  await expect(drawer).toBeVisible();
  await page.setViewportSize(DESKTOP);
  await expect(drawer).toBeHidden();
  await expect(page.getByRole("navigation", PRIMARY)).toHaveCount(1);
  await expect(page.getByRole("navigation", PRIMARY)).toBeVisible();

  await page.setViewportSize(PHONE);
  await open.click();
  await expect(drawer).toBeVisible();
  await page.keyboard.press("ControlOrMeta+k");
  await expect(drawer).toBeHidden();
  const palette = page.getByRole("dialog", { name: "Search and commands" });
  await expect(palette).toBeVisible();
  await expect(palette.getByRole("combobox")).toBeFocused();
});

test("promotion renders inside the shell", async ({ page }) => {
  await page.setViewportSize(DESKTOP);
  await page.goto("/promotion");
  await expect(page).toHaveTitle("The Storm promotion · Hub");
  await expect(
    page.locator("#content main").getByRole("heading", { level: 1 }),
  ).toHaveText("Promotion");
  const nav = page.getByRole("navigation", PRIMARY);
  await expect(nav).toBeVisible();
  await expect(nav.getByRole("link", { name: "Promotion" })).toHaveAttribute(
    "aria-current",
    "page",
  );
  // The page no longer brings a header and theme button of its own.
  await expect(page.getByRole("banner")).toHaveCount(0);
  await expect(page.getByRole("button", { name: /^Theme: / })).toHaveCount(1);
});

for (const viewport of [PHONE, DESKTOP]) {
  test(`pages fit ${String(viewport.width)}px without horizontal scrolling`, async ({
    page,
  }) => {
    await page.setViewportSize(viewport);
    for (const path of ["/", "/alerts", "/house", "/history", "/promotion"]) {
      await page.goto(path);
      await expect(page.locator("main h1")).toBeVisible();
      const overflow = await horizontalOverflow(page);
      expect(overflow.document, path).toBeLessThanOrEqual(0);
      expect(overflow.main, path).toBeLessThanOrEqual(0);
    }
  });
}

for (const colorScheme of ["light", "dark"] as const) {
  test(`the shell has no accessibility violations in the ${colorScheme} theme`, async ({
    page,
  }) => {
    await page.emulateMedia({ colorScheme });
    await page.setViewportSize(DESKTOP);
    await page.goto("/");
    await expect(page.locator("main h1")).toHaveText("Home");
    await expect(
      page.locator(`main:not(.kit-page) [data-kind="loading"]`),
    ).toHaveCount(0);
    expect(await violations(new AxeBuilder({ page }))).toEqual([]);
  });

  test(`the open drawer has no accessibility violations in the ${colorScheme} theme`, async ({
    page,
  }) => {
    await page.emulateMedia({ colorScheme });
    await page.setViewportSize(PHONE);
    await page.goto("/");
    await expect(page.locator("main h1")).toHaveText("Home");
    await expect(
      page.locator(`main:not(.kit-page) [data-kind="loading"]`),
    ).toHaveCount(0);
    // The closed state covers the top bar and the page beneath it.
    expect(await violations(new AxeBuilder({ page }))).toEqual([]);
    await page.getByRole("button", { name: "Open navigation" }).click();
    const drawer = page.getByRole("dialog", { name: "Navigation" });
    await expect(
      drawer.getByRole("navigation", PRIMARY).getByRole("link"),
    ).toHaveCount(NAV_LINK_COUNT);
    // Let the slide-in finish so contrast is measured on the settled drawer.
    await expect(drawer).not.toHaveAttribute("data-starting-style", "");
    expect(await violations(new AxeBuilder({ page }))).toEqual([]);
  });

  test(`/house and /history have no accessibility violations in the ${colorScheme} theme`, async ({
    page,
  }) => {
    await page.emulateMedia({ colorScheme });
    await page.setViewportSize(DESKTOP);
    for (const path of ["/house", "/history?scope=house"]) {
      await page.goto(path);
      await expect(page.locator("main h1")).toBeVisible();
      await expect(
        page.locator(`main:not(.kit-page) [data-kind="loading"]`),
      ).toHaveCount(0);
      expect(await violations(new AxeBuilder({ page })), path).toEqual([]);
    }
  });
}
