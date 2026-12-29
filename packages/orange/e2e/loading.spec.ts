import { expect, type Page, test } from "@playwright/test";

const STORY_PATH = "/item/40001001";

function collectHydrationIssues(page: Page): string[] {
  const issues: string[] = [];
  page.on("pageerror", (error) => {
    issues.push(`pageerror: ${error.message}`);
  });
  page.on("console", (msg) => {
    if (msg.type() === "error" || /hydrat/iu.test(msg.text())) {
      issues.push(`${msg.type()}: ${msg.text()}`);
    }
  });
  return issues;
}

test("the first list comes with the page, without another request", async ({
  page,
}) => {
  const queries: string[] = [];
  page.on("request", (request) => {
    const { pathname } = new URL(request.url());
    if (pathname.startsWith("/trpc/")) queries.push(pathname);
  });
  await page.goto("/");
  await expect(page.locator("[data-story-id]").first()).toBeVisible();
  await page.waitForLoadState("networkidle");
  expect(queries.filter((path) => /feeds|auth\.me/u.test(path))).toEqual([]);

  // A list opened later is a normal request.
  await page.getByRole("link", { name: "new", exact: true }).click();
  await expect(page).toHaveURL(/\/new/u);
  await expect.poll(() => queries.join(" ")).toContain("feeds.list");
});

test("a thread shows its story while the comments load", async ({ page }) => {
  await page.goto("/top");
  const story = page.locator('[data-story-id="40001001"]');
  const title = await story.locator(".hn-story-title-link").textContent();

  const held = Promise.withResolvers<null>();
  await page.route(/items\.detail/u, async (route) => {
    await held.promise;
    await route.continue();
  });
  await story.getByRole("link", { name: /comments/u }).click();
  await expect(page).toHaveURL(new RegExp(STORY_PATH, "u"));
  await expect(page.locator("h1.hn-item-title")).toContainText(title ?? "");
  await expect(page.getByText("Loading comments…")).toBeVisible();

  held.resolve(null);
  await expect(page.locator('[id^="c-"]').first()).toBeVisible();
  await expect(page.getByText("Loading comments…")).toBeHidden();
});

test("a note is written beside the name it is about", async ({
  page,
}, testInfo) => {
  await page.goto("/login");
  await page.getByLabel("HN Username").fill(`noter_${testInfo.project.name}`);
  await page.getByLabel("HN Password").fill("password");
  await page.getByRole("button", { name: "Sign in with HN" }).click();
  await expect(page.locator("header")).toContainText("noter_");

  await page.goto(STORY_PATH);
  const add = page.getByRole("button", { name: /^Add note for/u }).first();
  await add.click();
  const editor = page.getByRole("dialog");
  await expect(editor).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(editor).toBeHidden();
  await expect(add).toBeFocused();

  await add.click();
  await editor.getByLabel("Tag", { exact: true }).fill("kernel dev");
  await editor.getByRole("button", { name: "Save", exact: true }).click();
  await expect(editor).toBeHidden();
  await expect(
    page.getByRole("button", { name: /kernel dev/u }).first(),
  ).toBeVisible();
});

test("SSR renders feed and thread content with JavaScript disabled", async ({
  browser,
}) => {
  const context = await browser.newContext({ javaScriptEnabled: false });
  const page = await context.newPage();
  try {
    const homeResponse = await page.goto("/");
    expect(homeResponse?.status()).toBe(200);
    expect(homeResponse?.headers()["cache-control"]).toContain(
      "public, max-age=15",
    );
    expect(homeResponse?.headers()["vary"]).toContain("Cookie");
    await expect(page.locator("[data-story-id]").first()).toBeVisible();

    const itemResponse = await page.goto(STORY_PATH);
    expect(itemResponse?.status()).toBe(200);
    await expect(page.locator("h1.hn-item-title")).toBeVisible();
    await expect(page.locator('[id^="c-"]').first()).toBeVisible();
  } finally {
    await context.close();
  }
});

test("SSR pages hydrate with zero console errors or hydration warnings", async ({
  page,
}) => {
  const issues = collectHydrationIssues(page);

  for (const path of ["/", "/chrono", STORY_PATH]) {
    await page.goto(path);
    await page.waitForLoadState("networkidle");
  }
  expect(issues).toEqual([]);
});

test("uncookied /chrono hydrates cleanly in a non-UTC browser timezone", async ({
  browser,
}) => {
  const context = await browser.newContext({
    timezoneId: "America/Los_Angeles",
  });
  const page = await context.newPage();
  const issues = collectHydrationIssues(page);
  try {
    await page.goto("/chrono");
    await expect(page.locator("[data-story-id]").first()).toBeVisible();
    await page.waitForLoadState("networkidle");
    expect(issues).toEqual([]);
  } finally {
    await context.close();
  }
});
