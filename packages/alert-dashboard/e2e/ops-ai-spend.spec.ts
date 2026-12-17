import { expect, test } from "@playwright/test";

test("Hub AI separates purchases, provider usage, credit debt, catalog estimates, and cap verification", async ({
  page,
}) => {
  await page.goto("/ai");

  await expect(
    page
      .getByLabel("Paid API charges", { exact: true })
      .getByText("$12.50", { exact: true }),
  ).toBeVisible();
  await expect(page.getByText("of $50.00 budget")).toBeVisible();
  await expect(page.getByText(/warns at \$40\.00/u)).toBeVisible();
  await expect(
    page.getByText(/API-key Codex catalog estimate this month is \$8\.25/u),
  ).toBeVisible();

  const providers = page.getByRole("table", {
    name: "Provider credits and usage",
  });
  const openai = providers.getByRole("row", { name: /^OpenAI/u });
  await expect(openai).toContainText("$44.30");
  await expect(openai).toContainText("$155.70");
  await expect(openai).toContainText("$0.00");
  await expect(openai).toContainText("$200.00");
  await expect(openai).toContainText("Expires");

  const anthropic = providers.getByRole("row", { name: /^Anthropic/u });
  await expect(anthropic).toContainText("$62.00");
  await expect(anthropic).toContainText("Exhausted");
  await expect(anthropic).toContainText("$0.00");
  await expect(anthropic).toContainText("Balance due: $0.19");
  await expect(anthropic).toContainText("Renews");

  await page.getByText("Provider billing accounts (3)").click();
  const projects = page.getByRole("table", {
    name: "Provider billing accounts",
  });

  const renovate = projects.getByRole("row", { name: /renovate-enrichment/u });
  await expect(renovate).toContainText("OpenAI");
  await expect(renovate).toContainText("$11.35");
  await expect(renovate).toContainText("$30.00");
  await expect(renovate).toContainText("$18.65");
  await expect(renovate).toContainText("API-managed");

  const anthropicProd = projects.getByRole("row", { name: /Anthropic prod/u });
  await expect(anthropicProd).toContainText("$6.40");
  await expect(anthropicProd).toContainText("$10.00");
  await expect(anthropicProd).toContainText("$3.60");
  await expect(anthropicProd).toContainText("Console-verified");

  const anthropicDefault = projects.getByRole("row", {
    name: /Anthropic default/u,
  });
  await expect(anthropicDefault).toContainText("$55.60");
  await expect(anthropicDefault).toContainText("Unset");
  await expect(anthropicDefault).toContainText("Unverified");
});
