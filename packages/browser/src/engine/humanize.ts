import type { Locator, Page } from "patchright-core";

type HumanizePage = {
  readonly mouse: Pick<Page["mouse"], "move" | "click">;
};

type HumanizeLocator = Pick<
  Locator,
  "scrollIntoViewIfNeeded" | "boundingBox" | "click" | "pressSequentially"
>;

function randomBetween(min: number, max: number): number {
  return min + Math.random() * (max - min);
}

/** Moves the pointer to an exact point in several uneven steps. */
export async function approachPoint(
  page: HumanizePage,
  point: { readonly x: number; readonly y: number },
): Promise<void> {
  await page.mouse.move(
    point.x + randomBetween(-24, 24),
    point.y + randomBetween(-24, 24),
    { steps: Math.round(randomBetween(6, 14)) },
  );
  await page.mouse.move(point.x, point.y, {
    steps: Math.round(randomBetween(2, 5)),
  });
  await Bun.sleep(Math.round(randomBetween(35, 110)));
}

/** How long a person holds a button down. */
export function pointerPause(): Promise<void> {
  return Bun.sleep(Math.round(randomBetween(30, 95)));
}

export function typingDelayMs(): number {
  return Math.round(randomBetween(45, 115));
}

/**
 * Moves the pointer along a slightly curved path to the target locator's
 * bounding box before clicking, reducing robotic linear jump signatures on
 * stealth profiles.
 */
export async function humanizedClick(
  page: HumanizePage,
  locator: HumanizeLocator,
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
  locator: Pick<Locator, "click" | "pressSequentially">,
  text: string,
  timeoutMs: number,
): Promise<void> {
  await locator.click({ timeout: timeoutMs });
  await locator.pressSequentially(text, {
    delay: Math.round(randomBetween(45, 115)),
    timeout: timeoutMs,
  });
}
