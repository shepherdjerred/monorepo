import { AxeBuilder } from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import {
  choose,
  createIssue,
  removeScratchIssues,
  scratchTag,
  scratchTeam,
  selectRows,
  toastSaying,
} from "./data-helpers.ts";

test.afterEach(({ request }) => removeScratchIssues(request));

test("issue kind sets on detail, shows inline on rows, undoes with Cmd/Ctrl+Z, and persists", async ({
  page,
  request,
}) => {
  const tag = scratchTag();
  const identifier = await createIssue(request, {
    teamKey: scratchTeam,
    title: `Kind detail ${tag}`,
  });
  await page.goto(`/issues/${identifier}`);

  const kindSelect = page.locator("#property-kind");
  await expect(kindSelect).toHaveAttribute("data-value", "");

  await choose(kindSelect, "Bug");
  await expect(
    toastSaying(page, `${identifier} kind set to Bug`),
  ).toBeVisible();
  await expect(kindSelect).toHaveAttribute("data-value", "bug");

  await page.getByRole("heading", { name: "Properties" }).click();
  await page.keyboard.press("ControlOrMeta+z");
  await expect(toastSaying(page, `${identifier} change undone`)).toBeVisible();
  await expect(kindSelect).toHaveAttribute("data-value", "");

  const saved = page.waitForResponse(
    (response) => response.url().includes("issues.update") && response.ok(),
  );
  await choose(kindSelect, "Ops");
  await saved;
  await page.reload();
  await expect(kindSelect).toHaveAttribute("data-value", "ops");

  await page.goto(`/issues?team=${scratchTeam}&group=none&q=${tag}`);
  await expect(
    page.locator(`[data-picker="kind"][data-issue="${identifier}"]`),
  ).toHaveAttribute("data-value", "ops");
  await expect(
    page.locator(`li[data-row-issue="${identifier}"]`),
  ).toContainText("Ops");

  const { violations } = await new AxeBuilder({ page }).analyze();
  expect(
    violations.filter(
      ({ impact }) => impact === "serious" || impact === "critical",
    ),
  ).toEqual([]);
});

test("multi-value kind filter (including No kind), grouping by kind, and bulk kind update work", async ({
  page,
  request,
}, info) => {
  const mobile = info.project.name === "mobile";
  const tag = scratchTag();
  const bugId = await createIssue(request, {
    teamKey: scratchTeam,
    title: `Kind bug ${tag}`,
    kind: "bug",
  });
  const opsId = await createIssue(request, {
    teamKey: scratchTeam,
    title: `Kind ops ${tag}`,
    kind: "ops",
  });
  const untypedId = await createIssue(request, {
    teamKey: scratchTeam,
    title: `Kind none ${tag}`,
  });

  const issueRow = (id: string) => page.locator(`li[data-row-issue="${id}"]`);

  await page.goto(`/issues?team=${scratchTeam}&group=kind&q=${tag}`);
  await expect(issueRow(bugId)).toBeVisible();
  await expect(issueRow(opsId)).toBeVisible();
  await expect(issueRow(untypedId)).toBeVisible();
  await expect(page.getByRole("button", { name: /^Bug 1$/u })).toBeVisible();
  await expect(page.getByRole("button", { name: /^Ops 1$/u })).toBeVisible();
  await expect(
    page.getByRole("button", { name: /^No kind 1$/u }),
  ).toBeVisible();

  await page.getByRole("button", { name: /^Filter/u }).click();
  await page.getByRole("combobox", { name: "Filter by" }).fill("kind");
  await page.keyboard.press("Enter");
  await page.getByRole("option", { name: "Bug", exact: true }).click();
  await page.getByRole("option", { name: "No kind", exact: true }).click();
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");

  const chips = page.getByRole("list", { name: "Active filters" });
  await expect(chips).toContainText("Kind is Bug, No kind");
  await expect(issueRow(bugId)).toBeVisible();
  await expect(issueRow(untypedId)).toBeVisible();
  await expect(issueRow(opsId)).toHaveCount(0);

  await selectRows(page, [bugId, untypedId], mobile);
  const bulkSaved = page.waitForResponse(
    (response) => response.url().includes("issues.bulkUpdate") && response.ok(),
  );
  await choose(page.locator("#bulk-kind"), "Research");
  await bulkSaved;
  await expect(
    toastSaying(page, "Set kind of 2 issues to Research"),
  ).toBeVisible();
});
