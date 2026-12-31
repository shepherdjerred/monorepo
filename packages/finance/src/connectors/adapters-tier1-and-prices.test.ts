import { describe, expect, it } from "vitest";
import { claimSetupToken, SimpleFinAdapter } from "./adapters/simplefin.ts";
import { YahooEodPriceAdapter } from "./adapters/yahoo-eod.ts";
import type { FetchLike } from "./ports/interfaces.ts";
import { ConnectorAuthError, ConnectorDriftError } from "./ports/types.ts";

function requestUrl(input: string | URL | Request): string {
  if (typeof input === "string") return input;
  if (input instanceof URL) return input.toString();
  return input.url;
}

const simpleFinCard = (id: string, balance: string) => ({
  org: { name: "Example Bank" },
  id,
  name: `Example Credit Card ${id}`,
  currency: "USD",
  balance,
  "balance-date": 1_776_297_600,
  transactions: [],
});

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
          errors: [
            "Connection to Example Store Card may need attention. Auth required",
          ],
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

  it("keeps SimpleFIN's sign: owed below zero, a credit above", async () => {
    const adapter = new SimpleFinAdapter({
      accessUrl: "https://user:secret@bridge.simplefin.org/simplefin",
      fetch: async () =>
        Response.json({
          errlist: [],
          accounts: [
            simpleFinCard("owed", "-250.75"),
            simpleFinCard("credit", "30.00"),
          ],
        }),
    });
    const { accounts } = await adapter.syncAccountsAndTransactions();
    expect(
      accounts.map(({ type, balance }) => [type, balance.currentCents]),
    ).toEqual([
      ["credit_card", -25_075],
      ["credit_card", 3000],
    ]);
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
