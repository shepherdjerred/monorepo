import { expect, type Page } from "@playwright/test";

export async function waitForGuildLanding(page: Page): Promise<void> {
  // The overview fills one panel at a time, and on a cold server the network
  // can look idle between two of them. Wait for the panels themselves.
  await expect(
    page.getByRole("heading", { name: "Channels", exact: true }),
    "guild index must show the server overview",
  ).toBeVisible();
  await expect(
    page.locator('main [aria-busy="true"], main [data-loading="true"]'),
    "server overview must finish loading",
  ).toHaveCount(0);
}
