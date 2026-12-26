import { expect, test } from "@playwright/test";

const STORY_PATH = "/item/40001001";

test("the first list comes with the page, without another request", async ({
  page,
}) => {
  const queries: string[] = [];
  page.on("request", (request) => {
    const { pathname } = new URL(request.url());
    if (pathname.startsWith("/trpc/")) queries.push(pathname);
  });
  await page.goto("/chrono");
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
