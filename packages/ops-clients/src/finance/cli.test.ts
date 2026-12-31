import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runFinanceRead } from "./cli.ts";
import type { Fetch } from "@shepherdjerred/ops-clients/http.ts";

const ACCOUNT = {
  id: "checking",
  name: "Example Checking",
  institution: "Example Bank",
  balance: 1200.5,
  origin: "synced",
  asOf: "2026-01-02",
  isOld: false,
};
const OLD_LOAN = {
  ...ACCOUNT,
  id: "loan",
  name: "Example Loan",
  balance: -300.5,
  origin: "imported",
  asOf: "2025-11-30",
  isOld: true,
};
const NEW_CARD = {
  id: "card",
  name: "Example Card",
  status: "excluded",
  balance: -10,
  isNew: true,
};
const RESULTS: Readonly<Record<string, unknown>> = {
  "review.count": 3,
  "months.list": { currentMonth: "2026-01" },
  "accounts.overview": {
    today: "2026-01-02",
    netWorth: 900,
    owned: 1200.5,
    owed: 300.5,
    groups: [
      { id: "cash", accounts: [ACCOUNT] },
      { id: "loans", accounts: [OLD_LOAN] },
    ],
    uncounted: [NEW_CARD],
  },
  "transactions.list": {
    total: 7,
    transactions: [
      {
        id: "t1",
        date: "2026-01-02",
        merchant: "Example Cafe",
        accountId: "checking",
        account: "Example Checking",
        category: null,
        amount: -4.5,
        status: "needs_review",
        pending: false,
      },
    ],
  },
  "months.get": {
    month: "2026-01",
    income: 100,
    equitySale: 0,
    spending: 40,
    kept: 60,
    debtPaid: 10,
    invested: 20,
    categories: [{ name: "Dining", amount: 40, count: 2 }],
  },
};

let stdout = "";
let stderr = "";
let requests: { procedure: string; input: unknown; method: string }[] = [];

const defaultUrl = "https://finance.example.com";
const finance: Fetch = (input, init) => {
  const url = new URL(input);
  const procedure = url.pathname.replace("/trpc/", "");
  const raw = url.searchParams.get("input");
  requests.push({
    procedure,
    input: raw === null ? undefined : JSON.parse(raw),
    method: init?.method ?? "GET",
  });
  return Promise.resolve(
    Response.json({ result: { data: RESULTS[procedure] } }),
  );
};

beforeEach(() => {
  stdout = "";
  stderr = "";
  requests = [];
  vi.spyOn(process.stdout, "write").mockImplementation((chunk) => {
    stdout += String(chunk);
    return true;
  });
  vi.spyOn(console, "error").mockImplementation((line: unknown) => {
    stderr += String(line);
  });
});
afterEach(() => {
  vi.restoreAllMocks();
  process.exitCode = 0;
});

describe("toolkit finance reads", () => {
  it("gives net worth with its date and names what may be wrong with it", async () => {
    await runFinanceRead("summary", [], {
      defaultUrl,
      fetchFn: finance,
    });
    expect(stdout).toContain("Net worth $900.00 as of 2026-01-02");
    expect(stdout).toContain("Old balances: Example Loan (as of 2025-11-30)");
    expect(stdout).toContain("New and not counted yet: Example Card");
    expect(requests.every((request) => request.method === "GET")).toBe(true);
  });

  it("keeps accounts that do not count apart from those that do", async () => {
    await runFinanceRead("accounts", ["--json"], {
      defaultUrl,
      fetchFn: finance,
    });
    expect(JSON.parse(stdout)).toMatchObject({
      accounts: [
        { id: "checking", group: "cash", isOld: false },
        { id: "loan", group: "loans", isOld: true },
      ],
      notCounted: [{ id: "card" }],
    });
  });

  it("passes filters on and says when the limit cut the list", async () => {
    await runFinanceRead(
      "transactions",
      ["--search", "cafe", "--month", "2026-01", "--limit", "1"],
      { defaultUrl, fetchFn: finance },
    );
    expect(requests[0]?.input).toEqual({
      search: "cafe",
      month: "2026-01",
      limit: 1,
    });
    expect(stdout).toContain("-$4.50  Example Cafe  not filed");
    expect(stdout).toContain("the newest 1 of 7 matches");
  });

  it("defaults to Finance's current month and says it is not over", async () => {
    await runFinanceRead("cashflow", [], {
      defaultUrl,
      fetchFn: finance,
    });
    expect(requests.at(-1)?.input).toEqual({ month: "2026-01" });
    expect(stdout).toContain("2026-01 so far: income $100.00");
    expect(stdout).toContain("kept $60.00");
  });

  it.each([
    ["transactions", ["--limit", "201"]],
    ["summary", ["--search", "cafe"]],
    ["cashflow", ["--month", "2026-13"]],
    ["accounts", ["--unknown"]],
  ])("refuses bad %s arguments without a request", async (command, args) => {
    await runFinanceRead(command, args, {
      defaultUrl,
      fetchFn: finance,
    });
    expect(process.exitCode).toBe(2);
    expect(stderr).toContain("Error:");
    expect(requests).toEqual([]);
  });

  it("reports a Finance failure instead of an empty answer", async () => {
    await runFinanceRead("summary", [], {
      defaultUrl,
      fetchFn: () => Promise.resolve(new Response("no", { status: 503 })),
    });
    expect(stderr).toBe("Error: Finance: HTTP 503");
    expect(process.exitCode).toBe(2);
    expect(stdout).toBe("");
  });

  it.each(["import-monarch", undefined])(
    "leaves toolkit's own command %s alone",
    async (command) => {
      const options = { defaultUrl, fetchFn: finance };
      expect(await runFinanceRead(command, [], options)).toBe(false);
      expect(requests).toEqual([]);
    },
  );
});
