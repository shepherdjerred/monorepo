import { App } from "@shepherdjerred/finance/client/app.tsx";
import { createFinanceRouter } from "@shepherdjerred/finance/client/router.tsx";
import { createFakeApi } from "@shepherdjerred/finance/client/testing/fake-api.ts";
import "@shepherdjerred/finance/client/styles/index.css";
import { QueryClient } from "@tanstack/react-query";
import { createMemoryHistory } from "@tanstack/react-router";
import { expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import { render } from "vitest-browser-react";

test("edit the sale scenario, expand its grant with the keyboard and restore the quoted price", async () => {
  const api = createFakeApi();
  const history = createMemoryHistory({ initialEntries: ["/investments"] });
  await render(
    <App
      router={createFinanceRouter(history)}
      queryClient={new QueryClient()}
      trpcClient={api.client}
    />,
  );
  const price = page.getByLabelText("Share price ($)");
  await expect.element(price).toHaveValue(20);
  await price.fill("30");
  await page.getByLabelText("Withholding (%)").fill("25");
  await page.getByLabelText("Fee per sale ($)").fill("1");
  const summary = page.getByText("100 shares", { exact: true });
  await expect.element(summary).toBeVisible();
  const toggle = summary.element().closest("summary");
  if (toggle === null) throw new Error("Missing grant disclosure");
  toggle.focus();
  await userEvent.keyboard("{Enter}");
  await expect.element(page.getByText(/25.00% withheld/u)).toBeVisible();
  await expect.element(page.getByText("$2,249").first()).toBeVisible();
  await page.getByRole("button", { name: "Reset assumptions" }).click();
  await expect.element(price).toHaveValue(20);
  await expect.element(page.getByText(/41.00% withheld/u)).toBeVisible();
  expect(api.edits).toEqual([]);
});
