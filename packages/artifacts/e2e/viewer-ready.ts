import { expect, test, type Locator, type Page } from "@playwright/test";
import { resetAndSeed } from "./review-setup.ts";
import type { SeededBoards } from "./seed.ts";

export type ViewerRoute =
  | "inbox"
  | "board"
  | "outline"
  | "htmlV2"
  | "site"
  | "png"
  | "pdf"
  | "mp4"
  | "markdown"
  | "cast"
  | "mermaid"
  | "bin";

async function expectPicture(image: Locator, width: number): Promise<void> {
  await expect(image).toBeVisible();
  // A broken image can be complete and still show only its alt text.
  await expect(image).toHaveJSProperty("complete", true);
  await expect(image).toHaveJSProperty("naturalWidth", width);
}

/** Each spec resets its own fake service before visiting any routes. */
export function useSeededViewers() {
  let seeded: SeededBoards;
  test.beforeAll(async ({ baseURL }) => {
    test.setTimeout(120_000);
    seeded = await resetAndSeed(baseURL);
  });
  return (page: Page, route: ViewerRoute) => openViewer(page, seeded, route);
}

/** The shell mounts before the seeded demo data and lazy viewers are ready. */
async function expectViewerReady(
  page: Page,
  route: ViewerRoute,
): Promise<void> {
  const main = page.getByRole("main");
  await expect(main).toBeVisible();
  const frame = main.getByTestId("artifact-frame").contentFrame();
  switch (route) {
    case "inbox":
      await expect(
        main.getByTestId("inbox-row").locator('a[href="/b/demo"]'),
      ).toBeVisible();
      return;
    case "board":
      await expect(main.getByTestId("canvas-frame")).toHaveCount(10);
      await expect(
        main.locator('[data-tier="preview"] .ar-stage').first(),
      ).toBeVisible();
      await expect(
        main.locator('[data-tier="preview"]').getByTestId("frame-placeholder"),
      ).toHaveCount(0);
      return;
    case "outline":
      await expect(
        main.getByTestId("outline-frame").getByRole("link", {
          name: "Concept A",
          exact: true,
        }),
      ).toBeVisible();
      return;
    case "htmlV2":
      await expect(
        frame.getByRole("heading", { name: "Concept A v2", exact: true }),
      ).toBeVisible();
      return;
    case "site":
      await expect(frame.locator("#status")).toHaveText("app.js loaded");
      await expect(frame.locator("#status")).toBeVisible();
      return;
    case "png":
      await expectPicture(main.getByAltText("Gradient", { exact: true }), 240);
      return;
    case "pdf": {
      const firstPage = main.locator('[data-testid="pdf-page"][data-page="1"]');
      await expect(firstPage.locator("canvas")).toBeVisible();
      await expect(firstPage.locator(".textLayer")).toContainText("Page one");
      return;
    }
    case "mp4": {
      const video = main.locator("video");
      await expect(video).toBeVisible();
      await expect(video).toHaveAttribute("preload", "metadata");
      await expect(video).toHaveAttribute("src", /clip\.mp4/u);
      await expect(video).toHaveJSProperty("controls", true);
      // The same viewer is accessible on systems without an H.264 decoder.
      const supportsClip = await page.evaluate(() =>
        globalThis.document
          .createElement("video")
          .canPlayType('video/mp4; codecs="avc1.64000C"'),
      );
      if (supportsClip) {
        await expect(video).toHaveJSProperty("videoWidth", 320);
        await expect(video).toHaveJSProperty("videoHeight", 240);
      }
      return;
    }
    case "markdown": {
      const article = main.getByRole("article", { name: "Notes", exact: true });
      await expect(
        article.getByRole("heading", { name: "Fixture Markdown", exact: true }),
      ).toBeVisible();
      await expectPicture(
        article.getByAltText("Local picture", { exact: true }),
        120,
      );
      return;
    }
    case "cast": {
      const player = main.getByTestId("cast-player");
      await expect(player.locator(".ap-term")).toBeVisible();
      // The timer gains a remaining duration only after the 1.4s cast loads.
      await expect(player.locator(".ap-time-remaining")).toHaveText("-00:01");
      return;
    }
    case "mermaid":
      await expect(frame.locator("#diagram svg")).toBeVisible();
      await expect(frame.locator("#zoom-controls")).toBeVisible();
      return;
    case "bin":
      await expect(
        main.getByTestId("file-card").locator('a[download="data.bin"]'),
      ).toBeVisible();
  }
}
function viewerPath(seeded: SeededBoards, route: ViewerRoute): string {
  if (route === "inbox") return "/";
  if (route === "board") return "/b/demo";
  if (route === "outline") return "/b/demo/outline";
  return `/a/${seeded.demo[route].artifactId}`;
}

/** Let the content, fonts and finite transitions settle before inspecting the page. */
async function openViewer(
  page: Page,
  seeded: SeededBoards,
  route: ViewerRoute,
): Promise<void> {
  await page.goto(viewerPath(seeded, route));
  await expectViewerReady(page, route);
  await page.evaluate(async () => {
    await globalThis.document.fonts.ready;
    await Promise.allSettled(
      globalThis.document
        .getAnimations()
        .filter(
          (animation) =>
            animation.playState === "running" &&
            animation.effect?.getComputedTiming().iterations !==
              Number.POSITIVE_INFINITY,
        )
        .map((animation) => animation.finished),
    );
    await new Promise<void>((resolve) => {
      requestAnimationFrame(() => {
        requestAnimationFrame(() => {
          resolve();
        });
      });
    });
  });
}
