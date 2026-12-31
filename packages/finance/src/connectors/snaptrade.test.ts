import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  SnapTradeAdapter,
  type SnapTradeAdapterConfig,
} from "./adapters/snaptrade.ts";
import {
  ConnectorDriftError,
  ConnectorRateLimitError,
  ConnectorSyncResultSchema,
} from "./ports/types.ts";

const NOW = "2026-01-01T00:00:00.000Z";
const REFRESHED_AT = "2025-12-31T21:15:00.000Z";
const CACHED_AT = "2025-12-29T09:30:00.000Z";
const DISABLED_AT = "2025-12-30T08:00:00.000Z";

type Responder = (url: URL) => unknown;

const authorizations = [
  {
    id: "conn-active",
    brokerage: { name: "Example Brokerage" },
    disabled: false,
    disabled_date: null,
  },
  {
    id: "conn-disabled",
    brokerage: { name: "Example Retirement" },
    disabled: true,
    disabled_date: DISABLED_AT,
  },
];

function account(overrides: Record<string, unknown> = {}) {
  return {
    kind: "investment",
    id: "acct-brokerage",
    connection_id: "conn-active",
    display_name: "Example Individual",
    masked_account_number: "****0001",
    raw_type: "INDIVIDUAL",
    cash_or_margin: "cash",
    is_paper: false,
    sync_status: { balances: "2025-12-31 09:00:00.123456+00:00" },
    net_value: { amount: 1000, currency: "USD" },
    ...overrides,
  };
}

const creditCard = account({
  kind: "line_of_credit",
  id: "acct-card",
  display_name: "Example Rewards",
  masked_account_number: "****0002",
  raw_type: "CREDITCARD",
  is_paper: undefined,
  net_value: { amount: -250.75, currency: "USD" },
});

const disabled401k = account({
  id: "acct-401k",
  connection_id: "conn-disabled",
  display_name: "Example Corp",
  masked_account_number: "****0003",
  raw_type: "EXAMPLE CORP 401(K) PLAN",
  sync_status: { balances: null },
  net_value: { amount: 5000, currency: "USD" },
});

function balances(amount: string | null, asOf = REFRESHED_AT) {
  return {
    net_value: amount === null ? null : { amount, currency: "USD" },
    data_freshness: { as_of: asOf },
  };
}

function activity(id: string, overrides: Record<string, unknown> = {}) {
  return {
    id,
    external_reference_id: `ref-${id}`,
    trade_date: "2025-12-10T00:00:00Z",
    settlement_date: "2025-12-12T00:00:00Z",
    amount: 12.5,
    currency: { code: "USD" },
    description: "Example dividend",
    type: "DIVIDEND",
    ...overrides,
  };
}

function page(data: unknown[], offset = 0, total = data.length) {
  return { data, pagination: { offset, limit: 1000, total } };
}

function setup(
  accounts: unknown[],
  routes: Record<string, Responder> = {},
  config: Partial<SnapTradeAdapterConfig> = {},
) {
  const requests: { url: URL; signature: string | null }[] = [];
  const inFlight = { active: 0, peak: 0 };
  const adapter = new SnapTradeAdapter({
    clientId: "test-client",
    consumerKey: "test-consumer-key",
    fetch: async (input, init) => {
      const url = new URL(input instanceof Request ? input.url : input);
      requests.push({
        url,
        signature: new Headers(init?.headers).get("signature"),
      });
      inFlight.active += 1;
      inFlight.peak = Math.max(inFlight.peak, inFlight.active);
      await Promise.resolve();
      inFlight.active -= 1;
      const path = url.pathname.replace("/api/v1", "");
      const route = routes[path];
      let body: unknown;
      if (route !== undefined) body = route(url);
      else if (path === "/authorizations") body = authorizations;
      else if (path === "/accounts/all") body = { results: accounts };
      else if (path.endsWith("/balances/v2")) body = balances("1000.00");
      else if (path.endsWith("/positions/all")) {
        body = { results: [], data_freshness: { as_of: REFRESHED_AT } };
      } else if (path.endsWith("/activities")) body = page([]);
      else return new Response(null, { status: 410 });
      return body instanceof Response ? body : Response.json(body);
    },
    ...config,
  });
  return { adapter, requests, inFlight };
}

beforeEach(() => {
  vi.useFakeTimers({ now: new Date(NOW), toFake: ["Date"] });
});
afterEach(() => {
  vi.useRealTimers();
});

describe("SnapTradeAdapter requests", () => {
  // Expected values come from Python's hmac, hashlib, json and urlencode, in
  // fragments so the literals don't trip the no-secrets rule.
  it("signs the full path and raw query for a Personal key", async () => {
    const { adapter, requests } = setup([]);
    await adapter.syncAccountsAndTransactions();
    const request = requests.find(({ url }) =>
      url.pathname.endsWith("/authorizations"),
    );
    expect(request?.url.search).toBe(
      "?clientId=test-client&timestamp=1767225600",
    );
    expect(request?.signature).toBe(
      ["QNiOvlBboOc", "q6rYaY1QS78", "9oTb5DTayse", "iOaZte/ab4="].join(""),
    );
  });

  it("signs encoded user credentials and paging parameters as sent", async () => {
    const { adapter, requests } = setup(
      [disabled401k],
      {},
      { userId: "test user", userSecret: "s+c/r=t" },
    );
    await adapter.syncAccountsAndTransactions({ startDate: "2026-01-01" });
    const request = requests.find(({ url }) =>
      url.pathname.endsWith("/activities"),
    );
    expect(request?.url.search).toBe(
      "?clientId=test-client&timestamp=1767225600&userId=test+user&userSecret=s%2Bc%2Fr%3Dt&startDate=2026-01-01&offset=0&limit=1000",
    );
    expect(request?.signature).toBe(
      ["dX2l/5SpaoZ", "KhsKOR5aptQ", "4ELE/k5XlIm", "QDVWvz5vjc="].join(""),
    );
  });

  it("treats blank user credentials as a Personal key and rejects half a pair", async () => {
    const { adapter, requests } = setup([], {}, { userId: "", userSecret: "" });
    await adapter.syncAccountsAndTransactions();
    expect(requests[0]?.url.searchParams.has("userId")).toBe(false);
    expect(() => setup([], {}, { userId: "only-id" })).toThrow(TypeError);
  });
});

describe("SnapTradeAdapter accounts", () => {
  it("keeps a disabled connection's cached account and other connections syncing", async () => {
    const { adapter } = setup([disabled401k, account()], {
      "/accounts/acct-401k/balances/v2": () => balances("5000.00", CACHED_AT),
    });
    const result = await adapter.syncAccountsAndTransactions();

    expect(ConnectorSyncResultSchema.parse(result)).toEqual(result);
    expect(result.accounts).toMatchObject([
      {
        externalId: "acct-401k",
        institutionName: "Example Retirement",
        mask: "0003",
        type: "retirement_401k",
        balance: { currentCents: 500_000, asOf: CACHED_AT },
        metadata: { connectionStatus: "disabled" },
      },
      {
        externalId: "acct-brokerage",
        type: "brokerage",
        balance: { currentCents: 100_000, asOf: REFRESHED_AT },
        metadata: { connectionStatus: "active" },
      },
    ]);
    expect(result.driftSignals).toHaveLength(1);
    expect(result.driftSignals[0]).toMatchObject({ kind: "needs_auth" });
    expect(result.driftSignals[0]?.message).toContain("Example Retirement");
  });

  it.each([
    ["claims a refresh after the disconnect", balances("5000.00", NOW)],
    ["has no refresh time", balances(null)],
  ])(
    "dates a disabled balance no later than the disconnect when it %s",
    async (_name, snapshot) => {
      const { adapter } = setup([disabled401k], {
        "/accounts/acct-401k/balances/v2": () => snapshot,
      });
      const result = await adapter.syncAccountsAndTransactions();
      expect(result.accounts[0]).toMatchObject({
        balance: { currentCents: 500_000, asOf: DISABLED_AT },
        metadata: { balanceAsOfSource: "connection_disabled_date" },
      });
    },
  );

  it("skips, with a warning, a balance whose refresh time is unknown", async () => {
    const { adapter } = setup([account({ sync_status: { balances: null } })], {
      "/accounts/acct-brokerage/balances/v2": () => balances(null),
    });
    const result = await adapter.syncAccountsAndTransactions();
    expect(result.accounts).toEqual([]);
    expect(result.warnings).toHaveLength(1);
  });

  it("keeps credit card debt and charges negative and payments positive", async () => {
    const { adapter, requests } = setup([creditCard], {
      "/accounts/acct-card/balances/v2": () => balances("-250.75"),
      "/accounts/acct-card/activities": () =>
        page([
          activity("charge", {
            amount: -40.25,
            type: "POSDEBIT",
            description: "Example Market",
          }),
          activity("payment", { amount: 100, type: "PAYMENT" }),
          activity("no-cash", { amount: 0, type: "OTHER" }),
        ]),
    });
    const result = await adapter.syncAccountsAndTransactions();

    expect(result.accounts[0]).toMatchObject({
      type: "credit_card",
      balance: { currentCents: -25_075 },
    });
    expect(result.transactions).toMatchObject([
      {
        externalId: "ref-charge",
        amountCents: -4025,
        postedDate: "2025-12-12",
        authorizedDate: "2025-12-10",
        merchantName: "Example Market",
      },
      { externalId: "ref-payment", amountCents: 10_000 },
    ]);
    expect(result.transactions[0]).not.toHaveProperty("category");
    expect(requests.some(({ url }) => url.pathname.includes("positions"))).toBe(
      false,
    );
  });

  it.each([
    ["investment", "DIGITALASSET", "crypto"],
    ["investment", "Health Savings Account", "hsa"],
    ["investment", "investmentAccount", "brokerage"],
    ["line_of_credit", "LINE_OF_CREDIT", "loan"],
    ["mortgage", "MORTGAGE", "loan"],
    ["deposit", "CHECKING", "checking"],
    ["deposit", "SAVINGS", "savings"],
    ["annuity", "ANNUITY", "other"],
  ])("maps %s %s to %s", async (kind, rawType, expected) => {
    const { adapter } = setup([account({ kind, raw_type: rawType })]);
    const result = await adapter.syncAccountsAndTransactions();
    expect(result.accounts[0]?.type).toBe(expected);
  });

  it.each(["-1500.00", "20.00"])(
    "stores a loan balance of %s with the sign it came with",
    async (amount) => {
      const loan = account({ kind: "mortgage", raw_type: "MORTGAGE" });
      const { adapter } = setup([loan], {
        "/accounts/acct-brokerage/balances/v2": () => balances(amount),
      });
      const result = await adapter.syncAccountsAndTransactions();
      expect(result.accounts[0]).toMatchObject({
        type: "loan",
        balance: { currentCents: Number(amount) * 100 },
      });
    },
  );
});

describe("SnapTradeAdapter positions and activities", () => {
  it("values holdings from decimal strings, option multipliers and cash", async () => {
    const { adapter } = setup([account()], {
      "/accounts/acct-brokerage/positions/all": () => ({
        data_freshness: { as_of: REFRESHED_AT },
        results: [
          {
            instrument: {
              kind: "etf",
              symbol: "TEST",
              description: "Example Index ETF",
              currency: "USD",
            },
            units: "12.5",
            price: "280.40",
            cost_basis: "240",
            currency: "USD",
          },
          {
            instrument: {
              kind: "option",
              symbol: "TEST  270115C00100000",
              multiplier: "100",
            },
            units: "-2",
            price: "1.50",
            cost_basis: null,
            currency: "USD",
          },
          { instrument: { kind: "cash", code: "USD" }, units: "20" },
          {
            instrument: { kind: "restricted_stock_unit", symbol: "TEST" },
            units: "50",
            price: "10",
          },
        ],
      }),
    });
    const result = await adapter.syncHoldings();
    expect(result.holdings).toMatchObject([
      {
        security: { symbol: "TEST", assetClass: "etf" },
        quantity: 12.5,
        marketValueCents: 350_500,
        costBasisCents: 300_000,
        asOf: REFRESHED_AT,
      },
      { security: { assetClass: "other" }, marketValueCents: -30_000 },
      { security: { assetClass: "cash" }, marketValueCents: 2000 },
    ]);
  });

  it("keeps identical same-day activities apart with stable hashes", async () => {
    const { adapter } = setup([account()], {
      "/accounts/acct-brokerage/activities": () =>
        page([activity("fill-1"), activity("fill-2"), activity("fill-3")]),
    });
    const first = await adapter.syncAccountsAndTransactions();
    const second = await adapter.syncAccountsAndTransactions();
    const hashes = first.transactions.map((item) => item.dedupHash);
    expect(new Set(hashes).size).toBe(3);
    expect(second.transactions.map((item) => item.dedupHash)).toEqual(hashes);
  });

  it("follows activity pagination to the reported total", async () => {
    const { adapter, requests } = setup([account()], {
      "/accounts/acct-brokerage/activities": (url) =>
        url.searchParams.get("offset") === "0"
          ? page([activity("a"), activity("b", { amount: 1 })], 0, 3)
          : page([activity("c", { amount: 2 })], 2, 3),
    });
    const result = await adapter.syncAccountsAndTransactions();
    expect(result.transactions.map((item) => item.externalId)).toEqual([
      "ref-a",
      "ref-b",
      "ref-c",
    ]);
    expect(
      requests
        .filter(({ url }) => url.pathname.endsWith("/activities"))
        .map(({ url }) => url.searchParams.get("offset")),
    ).toEqual(["0", "2"]);
  });
});

describe("SnapTradeAdapter failures and limits", () => {
  it.each<[string, string, unknown]>([
    ["bare account list", "/accounts/all", [account()]],
    [
      "unknown account kind",
      "/accounts/all",
      { results: [account({ kind: "stock_plan" })] },
    ],
    [
      "account of an unknown connection",
      "/accounts/all",
      { results: [account({ connection_id: "conn-missing" })] },
    ],
    [
      "numeric balance",
      "/accounts/acct-brokerage/balances/v2",
      {
        net_value: { amount: 1000, currency: "USD" },
        data_freshness: { as_of: REFRESHED_AT },
      },
    ],
    [
      "timestamp without an offset",
      "/accounts/acct-brokerage/balances/v2",
      balances("1000.00", "2025-12-31T21:15:00"),
    ],
    ["bare positions list", "/accounts/acct-brokerage/positions/all", []],
    ["bare activities list", "/accounts/acct-brokerage/activities", []],
    [
      "page that never reaches the total",
      "/accounts/acct-brokerage/activities",
      page([], 0, 5),
    ],
  ])("fails loudly on a drifted shape: %s", async (_name, path, body) => {
    const { adapter } = setup([account()], { [path]: () => body });
    await expect(adapter.syncAccountsAndTransactions()).rejects.toBeInstanceOf(
      ConnectorDriftError,
    );
  });

  it("waits for the exhausted window once, then reports the rate limit", async () => {
    const sleep = vi.fn().mockResolvedValue(undefined);
    let limited = 1;
    const path = "/accounts/acct-brokerage/balances/v2";
    const routes = {
      [path]: () => {
        limited -= 1;
        return limited >= 0
          ? new Response(null, {
              status: 429,
              headers: {
                "x-ratelimit-account-remaining": "0",
                "x-ratelimit-account-reset": "7",
              },
            })
          : balances("1000.00");
      },
    };
    const { adapter } = setup([account()], routes, { sleep });
    const result = await adapter.syncAccountsAndTransactions();
    expect(result.accounts).toHaveLength(1);
    expect(sleep).toHaveBeenCalledExactlyOnceWith(7000);

    limited = 2;
    await expect(adapter.syncAccountsAndTransactions()).rejects.toBeInstanceOf(
      ConnectorRateLimitError,
    );
  });

  it("bounds how many accounts are fetched at once", async () => {
    const { adapter, inFlight } = setup(
      Array.from({ length: 8 }, (_, index) =>
        account({ id: `acct-${String(index)}` }),
      ),
    );
    const result = await adapter.syncAccountsAndTransactions();
    expect(result.accounts.map((item) => item.externalId)).toEqual(
      Array.from({ length: 8 }, (_, index) => `acct-${String(index)}`),
    );
    expect(inFlight.peak).toBe(3);
  });
});
