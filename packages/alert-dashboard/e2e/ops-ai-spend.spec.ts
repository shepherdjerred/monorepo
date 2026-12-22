import { expect, test } from "@playwright/test";

test("Hub AI separates provider usage, catalog estimates, and cap verification", async ({
  page,
}) => {
  await page.goto("/ai");

  await expect(
    page.getByRole("link", { name: "Explore LLM traces" }),
  ).toHaveAttribute("href", "/llm/traces");
  await expect(
    page.getByRole("link", { name: "Open Agents Fleet" }),
  ).toHaveAttribute("href", "/agents");

  await expect(
    page.getByText(/API-key Codex catalog estimate this month is \$8\.25/u),
  ).toBeVisible();

  const providers = page.getByRole("table", {
    name: "Provider API usage",
  });
  await expect(providers.getByRole("row", { name: /^OpenAI/u })).toContainText(
    "$44.30",
  );
  await expect(
    providers.getByRole("row", { name: /^Anthropic/u }),
  ).toContainText("$62.00");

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
