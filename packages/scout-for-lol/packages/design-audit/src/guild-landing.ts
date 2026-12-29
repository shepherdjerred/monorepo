import { expect, type Page } from "@playwright/test";

export async function waitForGuildLanding(
  page: Page,
  targetUrl: string,
): Promise<void> {
  // The index renders its heading before permissions select a section. The
  // replace navigation then moves focus to that heading, even if the network
  // was already idle. Let it finish before auditing the section's controls.
  const target = new URL(targetUrl);
  const prefix = `${target.pathname}/`;
  await expect(
    page,
    "guild index must open a section of the requested guild",
  ).toHaveURL(
    (url) =>
      url.origin === target.origin &&
      url.pathname.startsWith(prefix) &&
      /^[^/]+$/.test(url.pathname.slice(prefix.length)),
  );
  await expect(page.locator("main h1").first()).toBeFocused();
}
