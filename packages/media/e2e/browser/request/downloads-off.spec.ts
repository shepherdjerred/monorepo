import { expect } from "@playwright/test";
import {
  horizontalOverflow,
  inScenario,
  openSettled,
  test,
  violationDetails,
} from "#e2e/browser/support.ts";

const SENTENCE =
  "Your request will be saved, but downloads are switched off right now.";

for (const [name, off] of [
  ["says downloads are switched off", true],
  ["says nothing about downloads while they are on", false],
] as const) {
  test(`the request sheet ${name}`, async ({ page }) => {
    if (off) await inScenario(page, "downloads-off");
    await openSettled(page, "member", "/catalog/movie/155");
    const status = page.waitForResponse("**/api/v1/downloads/status");
    await page
      .getByRole("main")
      .locator('button[type="button"]')
      .filter({ hasText: /^Request$/u })
      .click();
    const sheet = page.getByRole("dialog", { name: "Request The Dark Knight" });
    const answer = await status;
    await answer.finished();
    await expect(sheet.getByText(SENTENCE)).toHaveCount(off ? 1 : 0);
    // Asking is still possible: the request is saved either way.
    await expect(sheet.getByRole("button", { name: "Request" })).toBeEnabled();
    expect(await violationDetails(page)).toEqual([]);
    expect(await horizontalOverflow(page)).toBe(0);
  });
}
