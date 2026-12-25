import { AxeBuilder } from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { captureAnalytics } from "./analytics.ts";

const AI_STORY = /Mixture-of-Experts/u;

async function expectCleanPage(page: Page) {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth <= window.innerWidth + 1,
  );
  expect(overflow).toBe(true);
  const axe = await new AxeBuilder({ page }).analyze();
  expect(axe.violations).toEqual([]);
}

async function signIn(page: Page, username: string) {
  await page.goto("/login");
  await page.getByLabel("HN Username").fill(username);
  await page.getByLabel("HN Password").fill("password");
  await page.getByRole("button", { name: "Sign in with HN" }).click();
  await expect(
    page.locator("header").getByRole("link", { name: "saved", exact: true }),
  ).toBeVisible();
}

test("signed-out visitors can hide AI stories, and the choice follows them into an account", async ({
  page,
}, testInfo) => {
  await page.goto("/");
  await expect(page.getByText(AI_STORY)).toBeVisible();

  await page.goto("/filters");
  await page.getByLabel("What to do with AI & LLMs").selectOption("HIDE");
  await page
    .getByLabel("What to do with Systems & Low-Level")
    .selectOption("TAG");
  await expectCleanPage(page);

  await page.goto("/");
  await expect(page.getByText("1 hidden")).toBeVisible();
  await expect(page.getByText(AI_STORY)).toBeHidden();
  await expect(page.locator(".hn-story-tag").first()).toHaveText("Systems");
  await page.getByRole("button", { name: "show", exact: true }).click();
  await expect(page.getByText(AI_STORY)).toBeVisible();
  await expectCleanPage(page);

  await signIn(page, `filters_${testInfo.project.name}`);
  await page.goto("/filters");
  await expect(page.getByLabel("What to do with AI & LLMs")).toHaveValue(
    "HIDE",
  );
  await expect
    .poll(() =>
      page.evaluate(() => localStorage.getItem("orange-local-filters")),
    )
    .toBeNull();
});

test("a signed-in reader can add a category and give it a folder", async ({
  page,
}, testInfo) => {
  const events = await captureAnalytics(page);
  await signIn(page, `folder_${testInfo.project.name}`);

  await page.goto("/filters");
  await page.getByLabel("Name", { exact: true }).fill("Databases");
  await page
    .getByLabel("Which stories belong in it?")
    .fill("Stories about SQLite or PostgreSQL");
  await page.getByRole("button", { name: "Add category" }).click();
  await expect(page.getByText(/^Saved\./u)).toBeVisible();

  await page.getByRole("button", { name: "New folder" }).click();
  await page.getByRole("button", { name: "Create folder" }).click();
  await page.getByLabel("Folder name").fill("Data");
  await page.getByRole("button", { name: "Create folder" }).click();
  await expect(page.getByText("Include at least one topic.")).toBeVisible();
  await page
    .getByRole("group", { name: "Topics" })
    .getByLabel("Databases")
    .selectOption("include");
  await expectCleanPage(page);
  await page.getByRole("button", { name: "Create folder" }).click();

  await page
    .locator("header")
    .getByRole("link", { name: "Data", exact: true })
    .click();
  await expect(page).toHaveURL(/\/folder\/data$/u);
  await expect(page.getByText(/SQLite WAL2/u)).toBeVisible();
  await expect
    .poll(events)
    .toContainEqual(["orange:folder_viewed", { sort: expect.any(String) }]);
  await expect(page.getByText(AI_STORY)).toBeHidden();

  await page.goto("/filters");
  await page.getByRole("button", { name: "Delete Data", exact: true }).click();
  await expect(page.getByText("Folder deleted.")).toBeVisible();
  await page.getByRole("button", { name: "Delete Databases" }).click();
  await expect(page.getByText("Category deleted.")).toBeVisible();
});

test("a story shows its topics and a gift link from the comments", async ({
  page,
}) => {
  await page.goto("/item/40001008");
  await expect(page.getByRole("link", { name: "gift link" })).toHaveAttribute(
    "href",
    /gift_code=/u,
  );
  await page.getByText(/^topics: Systems/u).click();
  await expect(page.getByText("Politics & Policy")).toBeVisible();
  await expectCleanPage(page);
});
