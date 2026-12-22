/**
 * The focused view starts below the floating pill, so no viewer renders under
 * it, and the Mermaid viewer fills the frame's width. The canvas is unchanged:
 * its frames pass under the pill on purpose.
 */
import { expect, test } from "@playwright/test";
import { openFocused, resetAndSeed } from "./review-setup.ts";
import type { SeededBoards } from "./seed.ts";

let seeded: SeededBoards;

test.beforeAll(async ({ baseURL }) => {
  test.setTimeout(120_000);
  seeded = await resetAndSeed(baseURL);
});

const KINDS = ["htmlV2", "mermaid", "cast", "mp4", "png", "pdf"] as const;

for (const kind of KINDS) {
  test(`the ${kind} viewer starts below the pill`, async ({ page }) => {
    await openFocused(page, seeded.demo[kind].artifactId);
    const pill = await page.getByTestId("floating-nav").boundingBox();
    const pane = await page
      .getByRole("region", { name: "Artifact" })
      .boundingBox();
    if (pill === null || pane === null) throw new Error("nothing to measure");
    expect(pane.y).toBeGreaterThanOrEqual(pill.y + pill.height);
  });
}

test("a mermaid diagram is enlarged to fill its frame, within reason", async ({
  page,
  isMobile,
}) => {
  await openFocused(page, seeded.demo.mermaid.artifactId);
  const svg = page
    .frameLocator("[data-testid=artifact-frame]")
    .locator("#diagram svg");
  await expect(svg).toBeVisible();
  const measured = await svg.evaluate((element) => {
    const natural =
      element instanceof SVGSVGElement ? element.viewBox.baseVal : null;
    const box = element.getBoundingClientRect();
    return {
      natural: natural?.width ?? 0,
      naturalHeight: natural?.height ?? 0,
      width: box.width,
      bottom: box.bottom,
      room: document.body.clientWidth - 48,
      height: window.innerHeight,
    };
  });
  expect(measured.natural).toBeGreaterThan(0);
  // Enlarged to fill its frame, but never past the cap or the frame. On a tall
  // diagram inside a responsive mobile viewport, frame height limits scale
  // below 1.5x while still filling the frame vertically (never shrinking below
  // 1x natural size when width fits).
  if (isMobile) {
    expect(measured.width).toBeGreaterThanOrEqual(measured.natural - 1);
    expect(measured.bottom).toBeGreaterThan(measured.height * 0.75);
  } else {
    expect(measured.width).toBeGreaterThan(measured.natural * 1.5);
  }
  expect(measured.width).toBeLessThanOrEqual(measured.natural * 3 + 1);
  expect(measured.width).toBeLessThanOrEqual(measured.room + 1);
  // This diagram is tall, so the frame's height (or natural 1x height) limits it.
  expect(measured.bottom).toBeLessThanOrEqual(
    Math.max(measured.height - 24, 24 + measured.naturalHeight) + 1,
  );
});

test("the canvas keeps its frames where they were", async ({
  page,
  isMobile,
}) => {
  await page.goto("/b/demo?view=canvas");
  await expect(page.getByTestId("canvas-frame").first()).toBeVisible();
  // The pill publishes its reach for the focused view only: the canvas stays
  // full-bleed inside the workspace (below the 48px mobile PhoneNav) and has no
  // viewer pane to inset.
  expect(await page.locator(".ar-viewer-pane").count()).toBe(0);
  const canvas = await page.locator(".ar-cv").first().boundingBox();
  expect(canvas?.y).toBe(isMobile ? 48 : 0);
});
