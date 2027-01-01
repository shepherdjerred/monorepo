import {
  assertResponsiveAndAccessible,
  setViewport,
  VIEWPORTS,
} from "@shepherdjerred/console-ui/testing/browser.ts";
import { QueryClient } from "@tanstack/react-query";
import { createMemoryHistory } from "@tanstack/react-router";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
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
  return { api, history, queryClient };
}

const heading = (name: string | RegExp) =>
  page.getByRole("heading", { level: 1, name });
const button = (name: string | RegExp) =>
  page.getByRole("button", { name, exact: typeof name === "string" });

function middle(element: Element): number {
  const { left, width } = element.getBoundingClientRect();
  return left + width / 2;
}

beforeEach(async () => {
  await setViewport(VIEWPORTS.desktop);
});

describe("every page", () => {
  for (const [url, title] of [
    ["/", "Up $150 in April"],
    ["/review", "4 transactions to check"],
    ["/review?view=new", "1 new transaction"],
    ["/trends?range=All", "Up $1,050 since July 2028"],
    ["/trends?range=6M&category=Pets", "Up $300 since October 2029"],
    ["/bills", "$40 of bills left in April"],
    ["/benefits", "Benefits"],
    ["/accounts", "$1,150 across 2 accounts"],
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

  for (const [name, url, control] of [
    ["a transaction", "/review?tx=odd", "Pets"],
    ["a card", "/accounts?account=card", "Save limit"],
    ["a benefit", "/benefits?owner=card&benefit=books", "Save enrollment date"],
    ["adding scores", "/accounts?score=new", "Save scores"],
    ["correcting a score", "/accounts?score=c", "Delete this score"],
  ] as const) {
    test(`the sheet for ${name} does too`, async () => {
      await open(url);
      await expect.element(page.getByRole("dialog")).toBeVisible();
      await expect.element(button(control)).toBeVisible();
      await assertResponsiveAndAccessible();
    }, 20_000);
  }
});

describe("benefits", () => {
  test("opens the purchase period from a transaction and returns to the same sheet", async () => {
    const { history } = await open("/transactions?tx=books");
    const dialog = page.getByRole("dialog");
    await dialog
      .getByRole("link", {
        name: /^Book credit · purchase · Needs verification/u,
      })
      .click();
    await expect.element(button("Save enrollment date")).toBeVisible();
    expect(history.location.pathname).toBe("/benefits");
    expect(history.location.search).toContain("year=2030");
    expect(history.location.search).toContain("period=2030-04-17");
    await userEvent.keyboard("{Escape}");
    await expect.element(dialog.getByText("EXAMPLE BOOKS 0001")).toBeVisible();
    expect(history.location.href).toBe("/transactions?tx=books");
  });

  test("a benefit lookup failure leaves transaction controls available", async () => {
    const { api } = await open("/transactions?tx=books", (fake) => {
      fake.fail("benefits.overview");
    });
    await expect.element(button("Retry benefits")).toBeVisible();
    await expect.element(button("Split into items")).toBeVisible();
    api.fail(null);
    await button("Retry benefits").click();
    await expect
      .element(
        page
          .getByRole("dialog")
          .getByRole("link", { name: /^Book credit · purchase/u }),
      )
      .toBeVisible();
  });

  test("keeps the last totals visible if a refresh fails", async () => {
    const { api, queryClient } = await open("/benefits");
    const total = page.getByText("$25.00", { exact: true }).first();
    await expect.element(total).toBeVisible();
    api.fail("benefits.overview");
    await queryClient.invalidateQueries();
    await expect
      .element(page.getByText(/Finance could not check for changes/u))
      .toBeVisible();
    await expect.element(total).toBeVisible();
  });

  test("opens evidence and returns to the filtered allowance by keyboard", async () => {
    const { history } = await open(
      "/benefits?in=card&status=Needs%20verification",
    );
    const link = page.getByRole("link", { name: /^Book credit/u });
    await expect.element(link).toBeVisible();
    link.element().focus();
    await userEvent.keyboard("{Enter}");
    const dialog = page.getByRole("dialog");
    await dialog.getByRole("link", { name: /^Example Books/u }).click();
    await expect.element(dialog.getByText("EXAMPLE BOOKS 0001")).toBeVisible();
    await userEvent.keyboard("{Escape}");
    await expect.element(button("Save enrollment date")).toBeVisible();
    await dialog
      .getByRole("combobox", { name: "Monthly allowance" })
      .selectOptions("2030-03-01");
    await expect
      .element(dialog.getByText("$25.00 posted · $0.00 potential"))
      .toBeVisible();
    await userEvent.keyboard("{Escape}");
    await expect.element(dialog).not.toBeInTheDocument();
    expect(history.location.search).toContain("in=card");
    await expect
      .element(page.getByRole("combobox", { name: "Status" }))
      .toHaveValue("Needs verification");
  });

  test("records use in cents and allows undo", async () => {
    const { api } = await open("/benefits?owner=card&benefit=books");
    await page.getByText("Record a use", { exact: true }).click();
    await page.getByLabelText(/Amount in dollars/u).fill("4.75");
    await button("Record use").click();
    await button(/^Undo use/u).click();
    await expect
      .poll(() => api.edits)
      .toEqual([
        [
          "benefits.decide",
          {
            accountId: "card",
            decision: {
              perkId: "books",
              action: "use",
              date: "2030-04-18",
              amount: 475,
            },
          },
        ],
        ["benefits.undo", { accountId: "card", id: "change" }],
      ]);
  });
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

  test("keeps the chosen month in the middle of the strip", async () => {
    await setViewport(VIEWPORTS.mobile);
    await open("/");
    await page
      .getByRole("combobox", { name: /^Go to/u })
      .selectOptions("2029-03");
    await expect.element(heading("Up $150 in March 2029")).toBeVisible();
    const strip = page.getByRole("navigation", { name: "Months" });
    const chosen = strip.getByRole("link", { name: "Mar 2029, +$150" });
    await expect
      .poll(() => Math.abs(middle(chosen.element()) - middle(strip.element())))
      .toBeLessThan(2);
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
  beforeEach(async () => {
    await setViewport(VIEWPORTS.mobile);
  });

  test("leads with what is unusual, and settles it from the dock", async () => {
    const { api } = await open("/review");
    const dock = page.getByRole("region", {
      name: "Check the next transaction",
    });
    await expect
      .element(
        dock.getByText(
          "Much larger than usual: you usually spend about $4 here.",
        ),
      )
      .toBeVisible();
    await dock.getByRole("button", { name: "Looks right, Books" }).click();
    await expect.element(heading("3 transactions to check")).toBeVisible();
    await expect
      .element(page.getByText("Example Books is in Books."))
      .toBeVisible();

    await expect.element(dock.getByText("ODDCO 77")).toBeVisible();
    await dock.getByRole("button", { name: "Skip" }).click();
    await expect.element(dock.getByText("Example Cafe")).toBeVisible();
    await dock.getByRole("link", { name: "Other" }).click();
    await page.getByLabelText("Find a category").fill("pet");
    await button("Pets").click();
    await expect.element(heading("2 transactions to check")).toBeVisible();

    await button("Undo").first().click();
    await expect.element(heading("3 transactions to check")).toBeVisible();
    expect(api.edits).toEqual([
      ["transactions.setCategory", { id: "books", category: "Books" }],
      ["transactions.setCategory", { id: "cafe", category: "Pets" }],
      ["transactions.undo", { undoId: "undo-2" }],
    ]);
  });

  test("accepts only the ones with nothing unusual together", async () => {
    const { api } = await open("/review");
    await button("Accept 2").click();
    await expect.element(heading("2 transactions to check")).toBeVisible();
    expect(api.edits).toEqual([
      ["review.acceptUsual", { ids: ["cafe", "shop"] }],
    ]);
    await expect.element(button(/^Accept/u)).not.toBeInTheDocument();
  });

  test("keeps what looks wrong until a person settles it", async () => {
    const { api } = await open("/review");
    const dock = page.getByRole("region", {
      name: "Check the next transaction",
    });
    await dock.getByRole("button", { name: "Looks wrong" }).click();
    await expect
      .element(page.getByRole("heading", { name: "You said this looks wrong" }))
      .toBeVisible();
    await expect.element(dock.getByText("ODDCO 77")).toBeVisible();
    await expect.element(heading("4 transactions to check")).toBeVisible();
    await button("It is fine: Example Books in Books").click();
    await expect.element(heading("3 transactions to check")).toBeVisible();
    expect(api.edits[0]).toEqual([
      "transactions.setFlagged",
      { id: "books", flagged: true },
    ]);
  });
});

describe("review", () => {
  test("puts a row back when the change fails", async () => {
    const { api } = await open("/review");
    await expect.element(heading("4 transactions to check")).toBeVisible();
    api.fail("transactions.setCategory");
    await button("Looks right: Example Cafe in Eating out").click();
    await expect
      .element(
        page.getByText("That did not work. The database is away").first(),
      )
      .toBeVisible();
    await expect.element(heading("4 transactions to check")).toBeVisible();
  });

  test("shows what was filed without asking, until it was seen", async () => {
    await open("/review");
    await page
      .getByRole("link", { name: /^1 transaction that Finance filed/u })
      .click();
    await expect.element(heading("1 new transaction")).toBeVisible();
    await expect
      .element(page.getByText("Price went up from $10.00 to $15.00."))
      .toBeVisible();
    await expect.element(page.getByText("Filed in Pets")).toBeVisible();
    await button("I have seen these").click();
    await expect.element(heading("Nothing new")).toBeVisible();
  });
});

describe("cards", () => {
  test("a card's balance says who owes it", async () => {
    const { api } = await open("/accounts?account=card");
    const amount = page.getByLabelText("Amount", { exact: true });
    const save = async (text: string) => {
      await amount.fill(text);
      await button("Save").click();
      await expect.element(amount).toHaveValue("");
    };
    await save("30.00");
    await page
      .getByRole("combobox", { name: "Who owes it" })
      .selectOptions("The bank owes me");
    await save("30.00");
    expect(
      api.edits.map(([path, input]) => [
        path,
        typeof input === "object" && input !== null && "balance" in input
          ? input.balance
          : null,
      ]),
    ).toEqual([
      ["accounts.setBalance", "-30.00"],
      ["accounts.setBalance", "30.00"],
    ]);
    await amount.fill("-30");
    await expect.element(page.getByText(/without a minus/u)).toBeVisible();
  });

  test("a missing limit is asked for, never shown as zero", async () => {
    const { api } = await open("/accounts");
    await expect
      .element(page.getByText(/^This covers 1 of 2 cards/u))
      .toBeVisible();
    await expect.element(page.getByText("Limit not known")).toBeVisible();
    await page.getByRole("link", { name: "Add limit of Example Card" }).click();
    const limit = page.getByLabelText("Credit limit");
    const problem = page.getByText("Write an amount above zero, like 5,000.");
    await limit.fill("0");
    await expect.element(problem).not.toBeInTheDocument();
    await userEvent.tab();
    await expect.element(problem).toBeVisible();
    await button("Fill in $1,000").click();
    await expect.element(limit).toHaveValue("1000.00");
    await button("Save limit").click();
    await expect.poll(() => api.edits.length).toBe(1);
    expect(api.edits[0]).toMatchObject([
      "accounts.setLimit",
      { id: "card", limit: "1000.00" },
    ]);
  });
});

describe("what needs attention", () => {
  test("is counted in the header exactly as Accounts lists it", async () => {
    await open("/accounts");
    const alert = page.getByRole("banner").getByRole("link", {
      name: /attention$/u,
    });
    const listed = page.getByRole("heading", {
      level: 3,
      name: /^(?:New account|Example Bank):/u,
    });
    await expect.element(alert).toHaveTextContent("2 need attention");
    await expect.element(listed).toHaveLength(2);
    await button("Count it").click();
    await expect.element(alert).toHaveTextContent("1 needs attention");
    await expect.element(listed).toHaveLength(1);
  });
});

describe("an account that should not count", () => {
  test("can be closed with a reason, and counted again", async () => {
    const { api } = await open("/accounts?account=card");
    await button("Stop counting this account").click();
    await assertResponsiveAndAccessible();
    await button("Stop counting it").click();
    await expect
      .element(page.getByText("Write a few words, so you know why later."))
      .toBeVisible();
    expect(api.edits).toEqual([]);
    await page.getByRole("radio", { name: /^It should never count/u }).click();
    await page.getByLabelText("Reason").fill("Not my money");
    await button("Stop counting it").click();
    await expect
      .element(page.getByRole("heading", { name: "Left out" }))
      .toBeVisible();
    await expect.element(page.getByText("Not my money")).toBeInViewport();
    await assertResponsiveAndAccessible();
    await button("Count it").click();
    await expect.element(button("Stop counting this account")).toBeVisible();
    expect(api.edits).toEqual([
      [
        "accounts.setStatus",
        { id: "card", status: "excluded", reason: "Not my money" },
      ],
      [
        "accounts.setStatus",
        { id: "card", status: "active", reason: "Counted by choice" },
      ],
    ]);
  }, 20_000);
});

describe("credit scores", () => {
  const dialog = page.getByRole("dialog");
  const bureau = (name: string) => dialog.getByRole("group", { name });

  test("start with the form and no made-up scores", async () => {
    await open("/accounts", (api) => {
      api.clearScores();
    });
    await expect.element(button("Save scores")).toBeVisible();
    await button("Save scores").click();
    await expect
      .element(page.getByText("Write in at least one score."))
      .toBeVisible();
    expect(page.getByText("See or correct").elements()).toHaveLength(0);
  });

  test("compare only the same bureau and model", async () => {
    await open("/accounts");
    await expect
      .element(page.getByText(/Up 11 points since Feb 10$/u))
      .toBeVisible();
    await expect
      .element(page.getByText(/First VantageScore 3.0 score here$/u))
      .toBeVisible();
    await expect.element(page.getByText("Not added yet")).toBeVisible();
  });

  test("are added for some bureaus, with last time's model", async () => {
    const { api } = await open("/accounts");
    await page.getByRole("link", { name: "Add scores" }).click();
    await expect
      .element(bureau("Experian").getByRole("combobox", { name: "Model" }))
      .toHaveValue("VantageScore 3.0");
    const score = bureau("Experian").getByLabelText("Score", { exact: true });
    await score.fill("900");
    await button("Save 1 score").click();
    await expect
      .element(page.getByText("Write a whole number from 300 to 850."))
      .toBeVisible();
    expect(api.edits).toEqual([]);
    await score.fill("668");
    await button("Save 1 score").click();
    await expect.element(dialog).not.toBeInTheDocument();
    await expect
      .element(page.getByText(/Up 13 points since Apr 10$/u))
      .toBeVisible();
    expect(api.edits).toMatchObject([
      [
        "credit.add",
        {
          scores: [
            {
              bureau: "experian",
              model: "VantageScore 3.0",
              score: 668,
              source: "Example Site",
            },
          ],
        },
      ],
    ]);
  });

  test("can be corrected and deleted", async () => {
    await open("/accounts");
    await page
      .getByRole("link", { name: /^Equifax/u })
      .first()
      .click();
    await dialog.getByLabelText("Score", { exact: true }).fill("721");
    await button("Save").click();
    await expect
      .element(page.getByText(/Up 20 points since Feb 10$/u))
      .toBeVisible();
    await page
      .getByRole("link", { name: /^Equifax/u })
      .first()
      .click();
    await button("Delete this score").click();
    await button("Yes, delete it").click();
    await expect
      .element(page.getByText(/First FICO 8 score here$/u))
      .toBeVisible();
  });
});

/** How wide one stretch of an element's text is drawn. */
function widthOf(node: Node, start: number, end: number): number {
  const range = document.createRange();
  range.setStart(node, start);
  range.setEnd(node, end);
  return range.getBoundingClientRect().width;
}

/** Where a chart's drawing area starts, and how wide it is. */
function plotOf(name: string): readonly (number | undefined)[] {
  const box = page
    .getByRole("img", { name })
    .element()
    .querySelector(".u-over")
    ?.getBoundingClientRect();
  return [box?.left, box?.width];
}

describe("trends", () => {
  test("lines up digits in tables, without holes at the commas", async () => {
    await open("/trends?range=All");
    await expect
      .element(page.getByRole("heading", { name: "By year" }))
      .toBeVisible();
    await document.fonts.ready;
    const digits = [...document.querySelectorAll("table.years .digits")];
    const widths = digits.flatMap(({ firstChild, textContent }) =>
      firstChild === null
        ? []
        : Array.from(textContent, (_digit, at) =>
            widthOf(firstChild, at, at + 1),
          ),
    );
    const widest = Math.max(...widths);
    expect(widest - Math.min(...widths)).toBeLessThan(0.1);
    const comma = digits
      .map((item) => item.nextSibling)
      .find((node) => node?.textContent === ",");
    if (comma === null || comma === undefined) throw new Error("No comma");
    expect(widthOf(comma, 0, 1)).toBeLessThan(widest / 2);
  });

  for (const size of ["desktop", "mobile"] as const) {
    test(`puts a month in the same place in both charts of a pair, on ${size}`, async () => {
      await setViewport(VIEWPORTS[size]);
      await open("/trends?range=All");
      const share = "Share of income you kept in each month";
      await expect
        .element(page.getByRole("img", { name: share }))
        .toBeVisible();
      await expect.poll(() => plotOf(share)[1]).toBeGreaterThan(200);
      expect(plotOf(share)).toEqual(
        plotOf("Income and spending in each month"),
      );
    });
  }

  test("says which months are incomplete instead of drawing zeros", async () => {
    await open("/trends?range=All");
    await expect
      .element(page.getByText(/^Before May 2028, only 2 of 5 accounts have/u))
      .toBeVisible();
    await expect
      .element(
        page.getByText("Only Jan to Mar of both years", { exact: false }),
      )
      .toBeVisible();
    await page.getByText("Show as a table").nth(1).click();
    await expect
      .element(
        page.getByRole("row", { name: "February 2028 Nothing recorded" }),
      )
      .toBeVisible();
  });

  test("keeps the range and category in the address", async () => {
    const { history } = await open("/trends");
    await page.getByRole("link", { name: /^6M/u }).click();
    await page.getByRole("link", { name: /^Pets/u }).click();
    await expect
      .element(
        page.getByRole("heading", { name: "Pets, $60 in a usual month" }),
      )
      .toBeVisible();
    expect(history.location.search).toBe("?range=6M&category=Pets");
  });
});

describe("leaving a search half typed", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  test("does not come back to search it", async () => {
    const { history } = await open("/transactions");
    const search = page.getByRole("searchbox", { name: "Search" });
    await expect.element(search).toBeVisible();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    await search.fill("shop");
    await page.getByRole("link", { name: "Bills" }).click();
    await expect.element(heading("$40 of bills left in April")).toBeVisible();
    vi.advanceTimersByTime(1000);
    expect(history.location.pathname).toBe("/bills");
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
