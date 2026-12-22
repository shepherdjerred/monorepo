import type { Locator, Page } from "patchright-core";

function randomBetween(min: number, max: number): number {
  return min + Math.random() * (max - min);
}

/**
 * Moves the pointer along a slightly curved path to the target locator's
 * bounding box before clicking, reducing robotic linear jump signatures on
 * stealth profiles.
 */
export async function humanizedClick(
  page: Page,
  locator: Locator,
  timeoutMs: number,
): Promise<void> {
  await locator.scrollIntoViewIfNeeded({ timeout: timeoutMs });
  const box = await locator.boundingBox({ timeout: timeoutMs });
  if (box === null) {
    await locator.click({ timeout: timeoutMs });
    return;
  }
  const targetX = box.x + box.width * randomBetween(0.3, 0.7);
  const targetY = box.y + box.height * randomBetween(0.3, 0.7);
  await page.mouse.move(targetX, targetY, {
    steps: Math.round(randomBetween(6, 14)),
  });
  await new Promise((resolve) => {
    setTimeout(resolve, Math.round(randomBetween(35, 110)));
  });
  await page.mouse.click(targetX, targetY, {
    delay: Math.round(randomBetween(30, 95)),
  });
}

export async function humanizedType(
  locator: Locator,
  text: string,
  timeoutMs: number,
): Promise<void> {
  await locator.click({ timeout: timeoutMs });
  await locator.pressSequentially(text, {
    delay: Math.round(randomBetween(45, 115)),
    timeout: timeoutMs,
  });
}
