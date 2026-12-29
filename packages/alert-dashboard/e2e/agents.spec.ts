import { expect, test } from "@playwright/test";
import { activityFixture } from "#modules/merge/activity-fixture.ts";

test("the dependency inspector links to the inspected PR", async ({ page }) => {
  const activity = activityFixture();
  const batch = activity.batches.items.find((entry) => entry.id === "MB-124");
  if (batch === undefined) throw new Error("Missing fixture batch MB-124");
  batch.mode = "atomic";
  batch.members.unshift({ pr: 2081, headSha: "a".repeat(40) });
  activity.batches.items = activity.batches.items.filter(
    (entry) => entry.id !== "MB-121",
  );
  await page.route("**/api/merge/v1/activity*", (route) =>
    route.fulfill({ json: activity }),
  );
  await page.goto("/agents/graph?mode=focus");
  const graph = page.getByRole("region", { name: "Agent graph" });
  await graph.getByRole("button", { name: /Required first.*#2081/u }).click();
  const inspector = graph.getByRole("complementary", {
    name: "Selected connection",
  });
  await expect(
    inspector.getByRole("link", { name: "#2081", exact: true }),
  ).toHaveAttribute(
    "href",
    "https://github.com/shepherdjerred/monorepo/pull/2081",
  );
  await expect(
    inspector.getByRole("link", { name: "View #2081 in merge queue" }),
  ).toHaveAttribute("href", /[?&]pr=2081/u);
});

test("agent graph follows a pull request through the fleet and back to the merge queue", async ({
  page,
}) => {
  await page.goto("/agents");
  await page
    .getByRole("navigation", { name: "Agents views" })
    .getByRole("link", { name: "Graph" })
    .click();
  const graph = page.getByRole("region", { name: "Agent graph" });
  await graph
    .getByRole("button", { name: /Pull request.*#5201/u })
    .first()
    .click();
  await graph.getByRole("radio", { name: "Focus" }).click();
  await expect(page).toHaveURL(/mode=focus/u);
  await expect(
    graph.getByRole("button", {
      name: /Child session.*Agents Backend Implementer/u,
    }),
  ).toBeVisible();
  await expect(
    graph
      .getByRole("button", { name: /Worktree.*central-agent-registry/u })
      .first(),
  ).toBeVisible();
  await graph.getByRole("button", { name: "Zoom in" }).click();
  await graph.getByRole("button", { name: "Fit graph" }).click();
  await graph.getByRole("radio", { name: /Machines/u }).click();
  const inspector = graph.getByRole("complementary", {
    name: "Selected connection",
  });
  await expect(inspector.getByRole("link", { name: "Links" })).toHaveAttribute(
    "href",
    /tab=links/u,
  );
  await inspector
    .getByRole("link", { name: "View #5201 in merge queue" })
    .click();
  await expect(page).toHaveURL(/\/merge\?.*pr=5201/u);
});

test("Hub Agents renders Herdr metadata, priorities, LLM usage, subtree totals, and canonical trace links", async ({
  page,
}) => {
  await page.goto("/agents");

  await expect(
    page.getByRole("link", { name: "Central Agent Registry Coordinator" }),
  ).toBeVisible();
  await expect(page.getByText("P0", { exact: true })).toBeVisible();
  await expect(page.getByText("Pinned", { exact: true })).toBeVisible();
  await expect(page.getByText("reviewing")).toBeVisible();
  await expect(
    page.getByText(/claude-opus-4-6.*18 turns.*237\.1K tok.*\$1\.48/u),
  ).toBeVisible();
  await expect(page.getByText("#5201")).toBeVisible();

  await page
    .getByRole("link", { name: "Central Agent Registry Coordinator" })
    .click();

  await expect(page.getByRole("heading", { name: "LLM Usage" })).toBeVisible();
  await expect(page.getByText("124,500")).toBeVisible();
  await expect(
    page.getByText("Consolidate Agents and LLM views in Hub"),
  ).toBeVisible();
  await expect(page.getByRole("link", { name: "LLM Traces" })).toHaveAttribute(
    "href",
    "/llm/traces",
  );
  await expect(page.getByRole("link", { name: "LLM Spend" })).toHaveAttribute(
    "href",
    "/llm/spend",
  );

  await page.getByRole("radio", { name: "Graph" }).click();
  await expect(
    page.getByRole("heading", { name: "Subtree LLM usage" }),
  ).toBeVisible();
  await expect(page.getByText("$2.10", { exact: true })).toBeVisible();

  await page.getByRole("radio", { name: /Links/u }).click();
  await expect(
    page.getByRole("link", { name: "Registry bootstrap trace" }),
  ).toHaveAttribute("href", "/llm/traces?traceId=trace-9f8e7d6c5b4a");
});

test("fleet search takes several words and a branch, and lists every machine", async ({
  page,
}) => {
  await page.goto("/agents");
  const field = page.getByRole("searchbox", { name: "Filter agents" });
  const coordinator = page.getByRole("link", {
    name: "Central Agent Registry Coordinator",
  });
  const implementer = page.getByRole("link", {
    name: "Agents Backend Implementer",
  });
  await expect(implementer).toBeVisible();

  await field.pressSequentially("agent registry coord");
  await expect(field).toHaveValue("agent registry coord");
  await expect(page).toHaveURL(/[?&]q=agent(?:\+|%20)registry(?:\+|%20)coord/u);
  await expect(implementer).toBeHidden();
  await expect(coordinator).toBeVisible();

  await field.fill("central-agent-registry");
  await expect(implementer).toBeVisible();

  await expect(
    page.getByRole("combobox", { name: "Filter by machine" }),
  ).toContainText("Jobs");
});
