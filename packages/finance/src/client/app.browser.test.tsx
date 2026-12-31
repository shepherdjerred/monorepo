import {
  assertResponsiveAndAccessible,
  setViewport,
  VIEWPORTS,
} from "@shepherdjerred/console-ui/testing/browser.ts";
import { QueryClient } from "@tanstack/react-query";
import { createMemoryHistory } from "@tanstack/react-router";
import { beforeEach, describe, expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import { render } from "vitest-browser-react";
import { App } from "./app.tsx";
import { createFinanceRouter } from "./router.tsx";
import "./styles/index.css";
import { createFakeApi } from "./testing/fake-api.ts";

async function open(
  url: string,
  prepare?: (api: ReturnType<typeof createFakeApi>) => void,
) {
  const api = createFakeApi();
  prepare?.(api);
  const history = createMemoryHistory({ initialEntries: [url] });
  const router = createFinanceRouter(history);
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  await render(
    <App queryClient={queryClient} router={router} trpcClient={api.client} />,
  );
  return { api, history };
}

const heading = (name: string | RegExp) =>
  page.getByRole("heading", { level: 1, name });
const button = (name: string | RegExp) =>
  page.getByRole("button", { name, exact: typeof name === "string" });

beforeEach(async () => {
  await setViewport(VIEWPORTS.desktop);
});

describe("every page", () => {
  for (const [url, title] of [
    ["/", "Up $150 in April"],
    ["/review", "4 transactions to sort"],
    ["/bills", "$40 of bills left in April"],
    ["/accounts", "$1,150 across 1 account"],
    ["/transactions", "Transactions"],
    ["/rules", "Rules for sorting"],
    ["/nowhere", "There is no page here"],
  ] as const) {
    test(`${url} fits, and passes WCAG 2.2 AA, at both sizes and themes`, async () => {
      await open(url);
      await expect.element(heading(title)).toBeVisible();
      await assertResponsiveAndAccessible();
    }, 20_000);
  }

  test("a transaction sheet does too", async () => {
    await open("/review?tx=odd");
    await expect.element(page.getByRole("dialog")).toBeVisible();
    await expect.element(button("Pets")).toBeVisible();
    await assertResponsiveAndAccessible();
  }, 20_000);
});

describe("month", () => {
  test("opens a month from long ago, and back returns", async () => {
    const { history } = await open("/");
    await expect.element(heading("Up $150 in April")).toBeVisible();
    await page
      .getByRole("combobox", { name: /^Go to/u })
      .selectOptions("2028-02");
    await expect.element(heading("Up $150 in February 2028")).toBeVisible();
    expect(history.location.pathname).toBe("/month/2028-02");
    history.back();
    await expect.element(heading("Up $150 in April")).toBeVisible();
  });

  test("moves along the months with the arrow keys", async () => {
    const { history } = await open("/");
    const april = page.getByRole("link", { name: "Apr 2030, +$150" });
    await expect.element(april).toHaveAttribute("aria-current", "page");
    april.element().focus();
    await userEvent.keyboard("{ArrowLeft}{Enter}");
    await expect.element(heading("Up $150 in March")).toBeVisible();
    expect(history.location.pathname).toBe("/month/2030-03");
  });

  test("goes from a category to its purchase and back again", async () => {
    const { history } = await open("/");
    await page.getByRole("link", { name: /^Groceries/u }).click();
    const dialog = page.getByRole("dialog");
    await expect.element(dialog.getByText("$250.00").first()).toBeVisible();
    await dialog.getByRole("link", { name: /^Example Shop/u }).click();
    await expect.element(dialog.getByText("EXAMPLE SHOP 0001")).toBeVisible();
    await userEvent.keyboard("{Escape}");
    await expect
      .element(dialog.getByRole("heading", { name: "Groceries" }))
      .toBeVisible();
    await userEvent.keyboard("{Escape}");
    await expect.element(dialog).not.toBeInTheDocument();
    expect(history.location.search).toBe("");
  });

  test("closes a shared link without leaving the page", async () => {
    const { history } = await open("/month/2030-02?figure=other");
    await expect.element(page.getByRole("dialog")).toBeVisible();
    await button("Close").click();
    await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
    expect(history.location.href).toBe("/month/2030-02");
  });

  test("says so when it cannot load, and tries again", async () => {
    let api: ReturnType<typeof createFakeApi> | undefined;
    await open("/", (fake) => {
      api = fake;
      fake.fail("months.get");
    });
    await expect
      .element(page.getByRole("alert").getByText("The database is away"))
      .toBeVisible();
    expect(page.getByText("$").elements()).toHaveLength(0);
    api?.fail(null);
    await button("Try again").click();
    await expect.element(heading("Up $150 in April")).toBeVisible();
  });
});

describe("review on a phone", () => {
  test("accepts, chooses, skips and undoes from the dock", async () => {
    await setViewport(VIEWPORTS.mobile);
    const { api } = await open("/review");
    const dock = page.getByRole("region", {
      name: "Sort the next transaction",
    });
    await dock.getByRole("button", { name: "Put in Eating out" }).click();
    await expect.element(heading("3 transactions to sort")).toBeVisible();
    await expect
      .element(page.getByText("Example Cafe is in Eating out."))
      .toBeVisible();

    await dock.getByRole("button", { name: "Skip for now" }).click();
    await expect.element(dock.getByText("Example Books")).toBeVisible();
    await dock.getByRole("link", { name: "Other" }).click();
    await page.getByLabelText("Find a category").fill("pet");
    await button("Pets").click();
    await expect.element(heading("2 transactions to sort")).toBeVisible();
    await expect.element(dock.getByText("ODDCO 77")).toBeVisible();
    await expect
      .element(dock.getByRole("link", { name: "Choose a category" }))
      .toBeVisible();

    await button("Undo").first().click();
    await expect.element(heading("3 transactions to sort")).toBeVisible();
    expect(api.edits).toEqual([
      ["transactions.setCategory", { id: "cafe", category: "Eating out" }],
      ["transactions.setCategory", { id: "books", category: "Pets" }],
      ["transactions.undo", { undoId: "undo-2" }],
    ]);
  });

  test("accepts only the real matches together", async () => {
    await setViewport(VIEWPORTS.mobile);
    const { api } = await open("/review");
    await button("Accept 2 matches").click();
    await expect.element(heading("2 transactions to sort")).toBeVisible();
    expect(api.edits).toEqual([
      ["review.acceptMatches", { ids: ["cafe", "shop"] }],
    ]);
    await expect.element(button(/^Accept/u)).not.toBeInTheDocument();
  });

  test("puts a row back when the change fails", async () => {
    const { api } = await open("/review");
    await expect.element(heading("4 transactions to sort")).toBeVisible();
    api.fail("transactions.setCategory");
    await button("Put Example Cafe in Eating out").click();
    await expect
      .element(
        page.getByText("That did not work. The database is away").first(),
      )
      .toBeVisible();
    await expect.element(heading("4 transactions to sort")).toBeVisible();
  });
});

test("hides a transaction that is not real, and brings it back", async () => {
  await setViewport(VIEWPORTS.desktop);
  const { api } = await open("/transactions");
  await page.getByRole("link", { name: /^ODDCO 77/u }).click();
  await button("Hide it, this is not real").click();
  await expect.element(page.getByText("3 transactions")).toBeVisible();
  await button("Undo").first().click();
  await expect.element(page.getByText("4 transactions")).toBeVisible();
  expect(api.edits[0]).toEqual([
    "transactions.setHidden",
    { id: "odd", hidden: true },
  ]);
});
