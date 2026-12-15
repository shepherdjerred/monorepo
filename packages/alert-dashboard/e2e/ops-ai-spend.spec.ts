import { expect, test } from "@playwright/test";

test("Hub AI separates actual purchases, provider usage, and catalog estimates", async ({
  page,
}) => {
  await page.goto("/ai");
  await expect(
    page
      .getByLabel("Paid API charges", { exact: true })
      .getByText("$12.50", { exact: true }),
  ).toBeVisible();
  await expect(page.getByText("of $50.00 budget")).toBeVisible();
  await expect(
    page.getByText(/API-key Codex catalog estimate this month is \$8\.25/u),
  ).toBeVisible();
  const providers = page.getByRole("table", {
    name: "Provider credits and usage",
  });
  const openai = providers.getByRole("row", { name: /^OpenAI/u });
  await expect(openai).toContainText("$155.70");
  await expect(openai).toContainText("$200.00");
  await expect(openai).toContainText("Expires");
  await expect(
    providers.getByRole("row", { name: /^Anthropic/u }),
  ).toContainText("Renews");
  await page.getByText("Temporal billing accounts (1)").click();
  const projects = page.getByRole("table", {
    name: "Temporal billing accounts",
  });
  await expect(
    projects.getByRole("row", { name: /renovate-enrichment/u }),
  ).toContainText("$30.00");
});
