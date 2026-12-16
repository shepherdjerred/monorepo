import { expect, type Page } from "@playwright/test";

export async function expectImagesLoaded(page: Page): Promise<void> {
  // An image can report itself complete a frame before its bytes land, so give
  // each one with a source until the timeout to have a size. The first request
  // for an asset after the dev server boots is its slowest; Data Dragon icons
  // took longer than five seconds on a cold emulated run.
  await expect
    .poll(
      async () =>
        await page
          .locator("img")
          .evaluateAll((images) =>
            images
              .filter(
                (image) =>
                  image instanceof HTMLImageElement &&
                  image.getAttribute("src") !== null &&
                  image.getAttribute("src") !== "" &&
                  image.naturalWidth === 0,
              )
              .map((image) => image.getAttribute("src") ?? "<missing src>"),
          ),
      { message: "images must load successfully", timeout: 15_000 },
    )
    .toEqual([]);
}
