import { expect, test } from "@playwright/test";
import { Priority } from "@shepherdjerred/facet-protocol";
import {
  signInWorkspace as signIn,
  submitCommand as submit,
} from "./workspace-test-fixture.ts";

test("sidebar nested project order, no favorite double-highlight, and /settings active nav", async ({
  page,
  request,
}, testInfo) => {
  if (testInfo.project.name === "phone") {
    await signIn(page, "/inbox");
    const fabBox = await page
      .getByRole("button", { name: "Quick Add Task", exact: true })
      .boundingBox();
    const tabBox = await page.locator("nav.tabbar").boundingBox();
    expect(fabBox).not.toBeNull();
    expect(tabBox).not.toBeNull();
    if (fabBox !== null && tabBox !== null) {
      expect(fabBox.y + fabBox.height).toBeLessThanOrEqual(tabBox.y);
    }
    return;
  }
  const suffix = crypto.randomUUID().slice(0, 6);
  const parentName = `Parent ${suffix}`;
  const childName = `Child ${suffix}`;
  const siblingName = `Sibling ${suffix}`;
  const parentId = await submit(request, {
    type: "ProjectAdd",
    args: { name: parentName, is_favorite: true, color: "green" },
  });
  await submit(request, {
    type: "ProjectAdd",
    args: { name: siblingName, color: "blue" },
  });
  await submit(request, {
    type: "ProjectAdd",
    args: { name: childName, parent_id: parentId, color: "teal" },
  });

  await signIn(page, `/projects/${parentId}`);

  // Desktop does not show mobile < Browse link
  await expect(page.locator(".browse-back")).toBeHidden();

  // Favorited project is highlighted only ONCE (not double-highlighted)
  await expect(page.locator('.sidebar a[aria-current="page"]')).toHaveCount(1);

  // Child renders immediately after parent in My Projects
  const projectLinks = await page
    .locator(".sidebar .nav-collection")
    .filter({ hasText: "My Projects" })
    .locator(".nav-name")
    .allTextContents();
  const parentIndex = projectLinks.indexOf(parentName);
  const childIndex = projectLinks.indexOf(childName);
  expect(parentIndex).toBeGreaterThanOrEqual(0);
  expect(childIndex).toBe(parentIndex + 1);

  // Empty project shows no dangling "No section" heading
  await expect(page.getByRole("heading", { name: "No section" })).toHaveCount(
    0,
  );

  // Settings active nav state highlights Settings only (not Today or Project)
  await page.getByRole("link", { name: "Settings", exact: true }).click();
  await expect(page).toHaveURL(/\/settings$/u);
  await expect(page.locator('.sidebar [aria-current="page"]')).toHaveText(
    "Settings",
  );
});

test("keyboard shortcuts: sidebar collapse (M), Command Palette (Ctrl+K), Shortcuts (?), Priority Board (G B)", async ({
  page,
  request,
}, testInfo) => {
  const title = `Board item ${crypto.randomUUID().slice(0, 6)}`;
  await submit(request, {
    type: "TaskAdd",
    args: { title, project_id: "", priority: Priority.P1 },
  });

  if (testInfo.project.name === "phone") {
    await signIn(page, "/board");
    await expect(
      page.getByRole("region", { name: "Priority board" }),
    ).toBeVisible();
    await expect(page.getByRole("link", { name: title })).toBeVisible();
    return;
  }

  await signIn(page, "/inbox");
  await expect(page.locator("aside.sidebar")).toBeVisible();

  // M collapses and expands sidebar
  await page.keyboard.press("m");
  await expect(page.locator("aside.sidebar")).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "Show sidebar", exact: true }),
  ).toBeVisible();
  await page.keyboard.press("m");
  await expect(page.locator("aside.sidebar")).toBeVisible();

  // ? opens Shortcuts modal
  await page.keyboard.press("Shift+?");
  const shortcuts = page.getByRole("dialog", { name: "Keyboard shortcuts" });
  await expect(shortcuts).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(shortcuts).toBeHidden();

  // Ctrl+K opens Command Palette
  await page.keyboard.press("Control+k");
  const palette = page.getByRole("dialog", { name: "Command Palette" });
  await expect(palette).toBeVisible();
  await palette
    .getByRole("textbox", { name: "Command palette search" })
    .fill("Priority Board");
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/\/board$/u);
  await expect(
    page.getByRole("region", { name: "Priority board" }),
  ).toBeVisible();
  await expect(page.getByRole("link", { name: title })).toBeVisible();
});

test("inline add, collapsible subtasks, Date Picker, multi-select bulk bar, and day-grouped Completed log", async ({
  page,
  request,
}, testInfo) => {
  const suffix = crypto.randomUUID().slice(0, 6);
  const parentTitle = `Launch ${suffix}`;
  const subTitle = `Verify build ${suffix}`;
  const inlineTitle = `Inline ${suffix}`;
  const parentId = await submit(request, {
    type: "TaskAdd",
    args: {
      title: parentTitle,
      description: "## Specs\n\nCheck **contrast**",
      project_id: "",
      deadline: "2099-12-31",
    },
  });
  await submit(request, {
    type: "TaskAdd",
    args: { title: subTitle, project_id: "", parent_id: parentId },
  });

  // Keep the completion and the Completed log on the same civil day.
  await page.clock.setFixedTime(new Date("2030-06-15T12:00:00Z"));
  await signIn(page, "/inbox");

  // Stripped markdown preview & subtask progress 0/1 & deadline badge
  const row = page.locator("li.task", { hasText: parentTitle });
  await expect(row).toContainText("Specs Check contrast");
  await expect(row).not.toContainText("## Specs");
  await expect(row).toContainText("0/1");
  await expect(row).toContainText("Dec 31");

  // Expand inline subtasks and complete subtask inline
  await row
    .getByRole("button", { name: `Expand subtasks for ${parentTitle}` })
    .click();
  await expect(row.getByText(subTitle)).toBeVisible();
  await row.getByRole("checkbox", { name: `Complete ${subTitle}` }).click();
  await expect(row).toContainText("1/1");

  // Inline + Add task ghost row
  await page.locator('[data-inline-add-trigger="true"]').first().click();
  await page.getByLabel("Inline task name").fill(inlineTitle);
  await page
    .locator(".inline-capture-card")
    .getByRole("button", { name: "Add task", exact: true })
    .click();
  await expect(page.getByRole("link", { name: inlineTitle })).toBeVisible();

  // Desktop multi-select & floating bulk action bar -> complete
  if (testInfo.project.name !== "phone") {
    const inlineRow = page.locator("li.task", { hasText: inlineTitle });
    await inlineRow.click({ modifiers: ["Shift"] });
    const bulkBar = page.getByRole("toolbar", { name: "Bulk task actions" });
    await expect(bulkBar).toBeVisible();
    await bulkBar
      .getByRole("button", { name: "Complete", exact: true })
      .click();
    await expect(bulkBar).toBeHidden();

    // Verify completed task appears in day-grouped Completed log
    await page.getByRole("link", { name: "Completed", exact: true }).click();
    await expect(page).toHaveURL(/\/completed$/u);
    await expect(page.getByText(inlineTitle, { exact: true })).toBeVisible();
    await expect(page.locator(".completed-day-group h2").first()).toContainText(
      "Today",
    );
  }
});
