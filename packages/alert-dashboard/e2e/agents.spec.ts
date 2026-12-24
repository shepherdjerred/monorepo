import { expect, test } from "@playwright/test";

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
