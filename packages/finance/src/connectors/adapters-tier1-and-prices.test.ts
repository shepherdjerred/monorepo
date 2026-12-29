import { describe, expect, it } from "vitest";
import { claimSetupToken, SimpleFinAdapter } from "./adapters/simplefin.ts";
import { SnapTradeAdapter } from "./adapters/snaptrade.ts";
import { TellerAdapter } from "./adapters/teller.ts";
import { YahooEodPriceAdapter } from "./adapters/yahoo-eod.ts";
import type { FetchLike } from "./ports/interfaces.ts";
import {
  ConnectorAuthError,
  ConnectorDriftError,
  ConnectorRateLimitError,
} from "./ports/types.ts";

function requestUrl(input: string | URL | Request): string {
  if (typeof input === "string") return input;
  if (input instanceof URL) return input.toString();
  return input.url;
}

const snapTradeFetchMock: FetchLike = async (input) => {
  const url = requestUrl(input);
  if (url.includes("/positions")) {
    return Response.json([
      {
        symbol: {
          symbol: {
            symbol: "VTI",
            description: "Vanguard Total Stock Market ETF",
            type: { code: "et" },
            currency: { code: "USD" },
          },
        },
        units: 12.5,
        price: 280.4,
        average_purchase_price: 240,
      },
    ]);
  }
  if (url.includes("/activities")) {
    return Response.json([
      {
        id: "act-1",
        trade_date: "2026-04-14",
        amount: 42.15,
        currency: { code: "USD" },
        description: "VTI Quarterly Dividend",
        type: "DIVIDEND",
      },
    ]);
  }
  return Response.json([
    {
      id: "schwab-1",
      institution_name: "Charles Schwab",
      name: "Individual Brokerage",
      number: "99887766",
      balance: { total: { amount: 3505, currency: "USD" } },
    },
  ]);
};

describe("Tier-1 adapters & Yahoo EOD price provider", () => {
  it("claims SimpleFIN setup token and handles errlist MFA auth errors", async () => {
    const claimUrl = "https://bridge.simplefin.org/simplefin/claim/abc123";
    const setupToken = Buffer.from(claimUrl, "utf8").toString("base64");

    const accessUrl = await claimSetupToken(setupToken, async (url, init) => {
      expect(requestUrl(url)).toBe(claimUrl);
      expect(init?.method).toBe("POST");
      return new Response("https://user:secret@bridge.simplefin.org/simplefin");
    });
    expect(accessUrl).toBe(
      "https://user:secret@bridge.simplefin.org/simplefin",
    );

    const mfaFailAdapter = new SimpleFinAdapter({
      accessUrl,
      fetch: async () =>
        Response.json({
          errlist: ["Connection to Chase requires MFA re-authentication"],
          accounts: [],
        }),
    });

    await expect(mfaFailAdapter.syncAccountsAndTransactions()).rejects.toThrow(
      ConnectorAuthError,
    );

    const partialMfaAdapter = new SimpleFinAdapter({
      accessUrl,
      fetch: async () =>
        Response.json({
          errors: ["MFA required for Chase"],
          accounts: [
            {
              org: { name: "Ally Bank" },
              id: "ally-1",
              name: "Ally High Yield Savings",
              currency: "USD",
              balance: "5000.00",
              "balance-date": 1_776_297_600,
              transactions: [],
            },
          ],
        }),
    });

    const partialResult = await partialMfaAdapter.syncAccountsAndTransactions();
    expect(partialResult.accounts).toHaveLength(1);
    expect(partialResult.driftSignals).toHaveLength(1);
    expect(partialResult.driftSignals[0]?.kind).toBe("needs_auth");
  });

  it("rejects unsafe SimpleFIN claim and access URLs before calling fetch", async () => {
    const blockedUrls = [
      "http://bridge.simplefin.org/simplefin/claim/abc",
      "file:///etc/passwd",
      ["javascript", "alert(1)"].join(":"),
      "https://localhost/claim",
      "https://127.0.0.1/claim",
      "https://[::1]/claim",
      "https://[::ffff:127.0.0.1]/claim",
      "https://10.0.0.1/claim",
      "https://172.16.0.5/claim",
      "https://192.168.1.1/claim",
      "https://100.64.0.1/claim",
      "https://169.254.169.254/latest/meta-data/",
      "https://kubernetes.default.svc.cluster.local/api",
      "https://metadata.google.internal/computeMetadata/v1/",
    ];

    for (const unsafeUrl of blockedUrls) {
      let fetchCalled = false;
      const neverFetch: FetchLike = async () => {
        fetchCalled = true;
        return new Response("unexpected");
      };

      const setupToken = Buffer.from(unsafeUrl, "utf8").toString("base64");
      await expect(claimSetupToken(setupToken, neverFetch)).rejects.toThrow(
        ConnectorAuthError,
      );
      expect(fetchCalled).toBe(false);

      const accessUrl = unsafeUrl.startsWith("https://")
        ? unsafeUrl.replace("https://", "https://user:pass@")
        : unsafeUrl.replace("http://", "http://user:pass@");
      const adapter = new SimpleFinAdapter({ accessUrl, fetch: neverFetch });
      await expect(adapter.syncAccountsAndTransactions()).rejects.toThrow(
        ConnectorAuthError,
      );
      expect(fetchCalled).toBe(false);
    }
  });

  it("syncs brokerage holdings and activities from SnapTradeAdapter", async () => {
    const adapter = new SnapTradeAdapter({
      clientId: "cid",
      consumerKey: "ckey",
      userId: "uid",
      userSecret: "usecret",
      fetch: snapTradeFetchMock,
    });

    const result = await adapter.syncAccountsAndTransactions();
    expect(result.accounts[0]?.type).toBe("brokerage");
    expect(result.holdings).toHaveLength(1);
    expect(result.holdings?.[0]?.security.symbol).toBe("VTI");
    expect(result.holdings?.[0]?.marketValueCents).toBe(350_500);
    expect(result.holdings?.[0]?.costBasisCents).toBe(300_000);
    expect(result.transactions[0]?.amountCents).toBe(4215);
  });

  it("maps Teller 429 rate-limit and 401 auth errors cleanly", async () => {
    const rateLimited = new TellerAdapter({
      accessToken: "tok",
      fetch: async () =>
        Response.json(
          { error: "rate_limited" },
          { status: 429, headers: { "Retry-After": "45" } },
        ),
    });
    await expect(rateLimited.syncAccountsAndTransactions()).rejects.toThrow(
      ConnectorRateLimitError,
    );

    const unauthorized = new TellerAdapter({
      accessToken: "tok",
      fetch: async () =>
        Response.json({ error: "unauthorized" }, { status: 401 }),
    });
    await expect(unauthorized.syncAccountsAndTransactions()).rejects.toThrow(
      ConnectorAuthError,
    );
  });

  it("fetches EOD stock/ETF/crypto quotes from YahooEodPriceAdapter and guards against schema drift", async () => {
    const yahoo = new YahooEodPriceAdapter({
      fetch: async (input) => {
        const url = requestUrl(input);
        if (url.includes("BTC-USD")) {
          return Response.json({
            chart: {
              result: [
                {
                  meta: {
                    symbol: "BTC-USD",
                    currency: "USD",
                    regularMarketPrice: 88_250.5,
                    chartPreviousClose: 87_000,
                    regularMarketTime: 1_776_297_600,
                  },
                },
              ],
            },
          });
        }
        return Response.json({
          chart: {
            result: [
              {
                meta: {
                  symbol: "VTI",
                  currency: "USD",
                  regularMarketPrice: 284.12,
                  chartPreviousClose: 282,
                  regularMarketTime: 1_776_297_600,
                },
              },
            ],
          },
        });
      },
    });

    const quotes = await yahoo.fetchQuotes(["vti", "btc-usd"]);
    expect(quotes).toHaveLength(2);
    expect(quotes[0]?.priceCents).toBe(28_412);
    expect(quotes[0]?.changeCents).toBe(212);
    expect(quotes[1]?.symbol).toBe("BTC-USD");
    expect(quotes[1]?.priceCents).toBe(8_825_050);

    const driftedYahoo = new YahooEodPriceAdapter({
      fetch: async () =>
        Response.json({
          chart: {
            result: [
              {
                meta: {
                  symbol: "VTI",
                  currency: "USD",
                  regularMarketTime: 1_776_297_600,
                },
              },
            ],
          },
        }),
    });

    await expect(driftedYahoo.fetchQuotes(["VTI"])).rejects.toThrow(
      ConnectorDriftError,
    );
  });
});
