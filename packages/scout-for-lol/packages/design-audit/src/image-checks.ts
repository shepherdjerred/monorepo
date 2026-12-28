import { expect, type Page } from "@playwright/test";

export function pendingImageSources(images: readonly unknown[]): string[] {
  const pending: string[] = [];
  for (const image of images) {
    if (!(image instanceof HTMLImageElement) || image.naturalWidth !== 0) {
      continue;
    }
    const source = image.getAttribute("src");
    if (source === null || source === "") continue;
    // Tips can mount after the initial image snapshot. Lazy images inside
    // closed details never enter the viewport. Preserve Astro's server-rendered
    // attributes during hydration, as in waitForStablePage.
    if (image.loading === "lazy" && image.closest("astro-island") === null) {
      image.loading = "eager";
    }
    pending.push(source);
  }
  return pending;
}

export async function expectImagesLoaded(page: Page): Promise<void> {
  // An image can report itself complete a frame before its bytes land, so give
  // each one with a source until the timeout to have a size. The first request
  // for an asset after the dev server boots is its slowest; Data Dragon icons
  // took longer than five seconds on a cold emulated run.
  await expect
    .poll(
      async () => await page.locator("img").evaluateAll(pendingImageSources),
      { message: "images must load successfully", timeout: 15_000 },
    )
    .toEqual([]);
}
