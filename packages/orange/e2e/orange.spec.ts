import { AxeBuilder } from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import { captureAnalytics } from "./analytics.ts";

test.describe("Orange frontend E2E", () => {
  test("anonymous browsing, chronological filters, search, and WCAG AA accessibility", async ({
    page,
  }) => {
    await page.goto("/");
    await expect(
      page.getByRole("link", { name: "Orange", exact: true }),
    ).toBeVisible();

    // Primary fixture story loads on front page
    const stories = page.locator("li.hn-story-row");
    await expect(stories.first()).toBeVisible();

    // Zero horizontal overflow on both desktop and phone viewports
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth + 1,
    );
    expect(overflow).toBe(true);

    // Accessibility check on front page
    const frontAxe = await new AxeBuilder({ page }).analyze();
    expect(frontAxe.violations).toEqual([]);

    // The chronological view shares the story row and has its own title
    await page.getByRole("link", { name: "chrono", exact: true }).click();
    await expect(page).toHaveURL(/\/chrono/);
    await expect(page.getByRole("button", { name: "top 10" })).toBeVisible();
    await page.getByRole("button", { name: "top 10" }).click();
    await expect(page).toHaveURL(/filter=top10/);
    await expect(page).toHaveTitle("Chronological | Orange");
    await expect(page.locator("li.hn-story-row").first()).toBeVisible();

    // Search view
    await page.getByRole("link", { name: "search", exact: true }).click();
    await expect(page).toHaveURL(/\/search/);
    await page
      .getByRole("searchbox", { name: "Search Hacker News" })
      .fill("SQLite");
    await page.getByRole("button", { name: "Search" }).click();
    await expect(page.getByText(/results/i)).toBeVisible();
  });

  test("HN SSO login, inline user notes & mute, comment reply, bookmark, and dark mode persist across reloads", async ({
    page,
  }, testInfo) => {
    const username = `jerred_${testInfo.project.name}`;
    const replyBody = `Great writeup from E2E (${testInfo.project.name})!`;

    await page.goto("/login");
    await page.getByLabel("HN Username").fill(username);
    await page.getByLabel("HN Password").fill("password");
    await page.getByRole("button", { name: "Sign in with HN" }).click();

    await expect(
      page.locator("header").getByRole("link", {
        name: new RegExp(`^${username}\\b`, "u"),
      }),
    ).toBeVisible();

    // Add a user note and mute via Settings -> Notes tab
    await page.getByRole("link", { name: "settings", exact: true }).click();
    await page.getByRole("button", { name: "notes", exact: true }).click();
    await expect(page).toHaveURL(/\/settings\?tab=notes/);
    await page.getByLabel("HN Username", { exact: true }).fill("tptacek");
    await page.getByLabel("Tag", { exact: true }).fill("security");
    await page
      .getByLabel("Note", { exact: true })
      .fill("Cryptography and infra expert");
    await page.getByRole("button", { name: "Save note" }).click();
    await expect(page.getByText("Saved user note.")).toBeVisible();
    await expect(
      page
        .locator("ul.hn-plain-list")
        .getByText("Cryptography and infra expert"),
    ).toBeVisible();

    // Open primary fixture story and verify comment tree, inline user note badge, and reply
    await page.goto("/item/40001001");
    const storyTitle = page.locator("h1.hn-item-title a").first();
    await expect(storyTitle).toBeVisible();
    await expect(page).toHaveTitle(
      `${(await storyTitle.textContent()) ?? ""} | Orange`,
    );
    await expect(page.getByText("security").first()).toBeVisible();

    // Post a reply
    await page.getByPlaceholder("Add a comment…").fill(replyBody);
    await page.getByRole("button", { name: "Add comment" }).click();
    await expect(page.getByText(replyBody)).toBeVisible();

    // Bookmark story & verify in /saved
    await page.getByRole("button", { name: "save", exact: true }).click();
    await expect(
      page.getByRole("button", { name: "saved", exact: true }),
    ).toBeVisible();
    await page.getByRole("link", { name: "saved", exact: true }).click();
    await expect(page).toHaveURL(/\/saved/);
    await expect(page.locator(".hn-list-row").first()).toBeVisible();

    // Switch color scheme to Dark and verify <meta name="color-scheme"> persists after reload
    await page.getByRole("link", { name: "settings", exact: true }).click();
    await page.getByLabel("Theme").selectOption("catppuccin");
    await Promise.all([
      page.waitForResponse(
        (response) =>
          response.url().includes("updatePreferences") &&
          (response.request().postData() ?? "").includes("dark"),
      ),
      page.getByLabel("Light or dark").selectOption("dark"),
    ]);
    await page.reload();
    await expect(page.locator("html")).toHaveAttribute(
      "data-palette",
      "catppuccin",
    );
    const colorScheme = await page
      .locator('meta[name="color-scheme"]')
      .getAttribute("content");
    expect(colorScheme).toBe("dark");

    await expect(
      page.getByRole("heading", { level: 1, name: "Settings" }),
    ).toBeVisible();
    const settingsAxe = await new AxeBuilder({ page }).analyze();
    expect(settingsAxe.violations).toEqual([]);
  });

  test("page views, story visits, and theme changes follow navigation, the account, and other tabs", async ({
    page,
    context,
  }, testInfo) => {
    const events = await captureAnalytics(page);
    const scheme = page.locator('meta[name="color-scheme"]');

    await page.goto("/login");
    await page.getByLabel("HN Username").fill(`views_${testInfo.project.name}`);
    await page.getByLabel("HN Password").fill("password");
    await page.getByRole("button", { name: "Sign in with HN" }).click();
    await expect(page.locator("li.hn-story-row").first()).toBeVisible();
    await page.getByRole("link", { name: "chrono", exact: true }).click();
    await page.getByRole("button", { name: "top 10" }).click();
    await expect.poll(events).toEqual([
      ["orange:login_completed", { method: "password" }],
      ["orange:feed_viewed", { feed: "top", page: 1 }],
      ["orange:chrono_viewed", { filter: "all" }],
      ["orange:chrono_viewed", { filter: "top10" }],
    ]);

    // Opening a story while signed in records one visit
    const visits: string[] = [];
    page.on("request", (request) => {
      if (request.url().includes("items.markVisited")) {
        visits.push(request.postData() ?? "");
      }
    });
    await page.goto("/item/40001001");
    await expect(page.locator("h1.hn-item-title")).toBeVisible();
    await expect.poll(() => visits.length).toBe(1);
    expect(visits[0]).toContain("40001001");

    // The account's theme is used where this browser has not chosen one
    await page.goto("/settings");
    await Promise.all([
      page.waitForResponse((response) =>
        response.url().includes("updatePreferences"),
      ),
      page.getByLabel("Light or dark").selectOption("dark"),
    ]);
    await page.evaluate(() => {
      localStorage.removeItem("orange-appearance");
    });
    await page.reload();
    await expect(scheme).toHaveAttribute("content", "dark");
    await expect(page.getByLabel("Light or dark")).toHaveValue("dark");

    // A theme chosen in another tab applies here
    const other = await context.newPage();
    await other.goto("/settings");
    await other.getByLabel("Light or dark").selectOption("light");
    await expect(scheme).toHaveAttribute("content", "light");
    await expect(page.getByLabel("Light or dark")).toHaveValue("light");
    expect(visits).toHaveLength(1);
  });
});
