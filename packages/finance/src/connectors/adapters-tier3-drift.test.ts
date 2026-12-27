import { describe, expect, it } from "vitest";
import { CostcoGraphqlAdapter } from "./adapters/costco-graphql.ts";
import { FidelityNetBenefitsAdapter } from "./adapters/fidelity-netbenefits.ts";
import { RobinhoodGoldAdapter } from "./adapters/robinhood-gold.ts";
import { RobinhoodNummusAdapter } from "./adapters/robinhood-nummus.ts";
import type { FetchLike } from "./ports/interfaces.ts";
import { ConnectorAuthError, ConnectorDriftError } from "./ports/types.ts";

function requestUrl(input: string | URL | Request): string {
  if (typeof input === "string") return input;
  if (input instanceof URL) return input.toString();
  return input.url;
}

function assertDriftError(
  caught: unknown,
  expectedAdapterKey: string,
): ConnectorDriftError {
  if (!(caught instanceof ConnectorDriftError)) {
    throw new TypeError(
      `Expected ConnectorDriftError, received ${String(caught)}`,
    );
  }
  expect(caught.signal.kind).toBe("schema_drift");
  expect(caught.signal.adapterKey).toBe(expectedAdapterKey);
  return caught;
}

describe("Tier-3 Robinhood Gold & Nummus strict Zod schema_drift detection", () => {
  it("RobinhoodGoldAdapter throws typed ConnectorDriftError when balances.currentMicro is mutated", async () => {
    const adapter = new RobinhoodGoldAdapter({
      bearerToken: "rh-session",
      fetch: async () =>
        Response.json({
          data: {
            creditAccount: {
              id: "rh-card-1",
              balances: {
                currentBalanceMicros: -50_000_000,
              },
              transactionSearch: { edges: [] },
            },
          },
        }),
    });

    const caught = await adapter
      .syncAccountsAndTransactions()
      .catch((error: unknown) => error);
    const drift = assertDriftError(caught, "robinhood_gold");
    expect(drift.signal.issues?.length).toBeGreaterThan(0);
  });

  it("RobinhoodNummusAdapter normalizes crypto holdings and throws ConnectorDriftError on mutated payload", async () => {
    const okAdapter = new RobinhoodNummusAdapter({
      accessToken: "nummus-token",
      fetch: async () =>
        Response.json({
          results: [
            {
              id: "hold-btc-1",
              account_id: "rh-crypto-1",
              currency: { code: "BTC", name: "Bitcoin" },
              quantity: "0.25",
              mark_price: "88000.00",
              cost_bases: [
                { direct_cost_basis: "15000.00", direct_quantity: "0.25" },
              ],
            },
          ],
        }),
    });

    const holdingsRes = await okAdapter.syncHoldings();
    expect(holdingsRes.holdings).toHaveLength(1);
    expect(holdingsRes.holdings[0]?.security.symbol).toBe("BTC");
    expect(holdingsRes.holdings[0]?.marketValueCents).toBe(2_200_000);
    expect(holdingsRes.holdings[0]?.costBasisCents).toBe(1_500_000);
    expect(holdingsRes.balances[0]?.currentCents).toBe(2_200_000);

    const driftedAdapter = new RobinhoodNummusAdapter({
      accessToken: "nummus-token",
      fetch: async () =>
        Response.json({
          results: [
            {
              id: "hold-btc-1",
              account_id: "rh-crypto-1",
              currency: { code: "BTC", name: "Bitcoin" },
              quantity: "0.25",
            },
          ],
        }),
    });

    const caught = await driftedAdapter
      .syncHoldings()
      .catch((error: unknown) => error);
    assertDriftError(caught, "robinhood_nummus");
  });
});

describe("Tier-3 Costco GraphQL & Fidelity NetBenefits strict Zod schema_drift detection", () => {
  it("CostcoGraphqlAdapter refreshes 90-day Azure AD B2C token and extracts items + WA sales tax line", async () => {
    let tokenRefreshed = false;
    const fetchMock: FetchLike = async (input) => {
      const url = requestUrl(input);
      if (url.includes("/oauth2/v2.0/token")) {
        tokenRefreshed = true;
        return Response.json({
          access_token: "fresh-b2c-access-token",
          refresh_token: "rotated-90d-refresh-token",
          expires_in: 3600,
          token_type: "Bearer",
        });
      }
      return Response.json({
        data: {
          receiptsWithCounts: {
            receipts: [
              {
                transactionBarcode: "2101100420260415",
                transactionDateTime: "2026-04-15T17:22:00",
                warehouseName: "SEATTLE #0001",
                warehouseState: "WA",
                receiptType: "WAREHOUSE",
                subTotal: 64.98,
                taxes: 6.66,
                total: 71.64,
                itemArray: [
                  {
                    itemNumber: "100123",
                    itemDescription01: "KS ORGANIC OLIVE OIL",
                    unit: 1,
                    amount: 24.99,
                  },
                  {
                    itemNumber: "200456",
                    itemDescription01: "KS PAPER TOWELS 12PK",
                    unit: 2,
                    amount: 39.99,
                    taxFlag: "Y",
                  },
                ],
              },
            ],
          },
        },
      });
    };

    const adapter = new CostcoGraphqlAdapter({
      clientId: "costco-client-id",
      refreshToken: "initial-90d-refresh-token",
      membershipNumber: "111888999444",
      fetch: fetchMock,
    });

    const result = await adapter.syncAccountsAndTransactions({
      startDate: "2026-04-01",
      endDate: "2026-04-30",
    });

    expect(tokenRefreshed).toBe(true);
    expect(result.transactions).toHaveLength(1);
    const tx = result.transactions[0];
    expect(tx?.amountCents).toBe(-7164);
    expect(tx?.lineItems).toHaveLength(3);
    const taxLine = tx?.lineItems?.find(
      (item) => item.category === "sales_tax",
    );
    expect(taxLine?.description).toBe("WA Sales Tax");
    expect(taxLine?.totalCents).toBe(666);
  });

  it("CostcoGraphqlAdapter throws ConnectorAuthError on expired B2C refresh token and ConnectorDriftError on mutated payload", async () => {
    const expiredAdapter = new CostcoGraphqlAdapter({
      clientId: "cid",
      refreshToken: "expired-token",
      membershipNumber: "111888999444",
      fetch: async () =>
        Response.json({ error: "invalid_grant" }, { status: 400 }),
    });
    await expect(expiredAdapter.syncAccountsAndTransactions()).rejects.toThrow(
      ConnectorAuthError,
    );

    const driftedAdapter = new CostcoGraphqlAdapter({
      clientId: "cid",
      refreshToken: "valid-token",
      membershipNumber: "111888999444",
      accessToken: "already-valid-token",
      accessTokenExpiresAtMs: Date.now() + 600_000,
      fetch: async () =>
        Response.json({
          data: {
            receiptsWithCounts: {
              receipts: [
                {
                  transactionBarcode: "999",
                  transactionDateTime: "2026-04-15",
                  warehouseName: "SEATTLE",
                },
              ],
            },
          },
        }),
    });

    const caught = await driftedAdapter
      .syncAccountsAndTransactions()
      .catch((error: unknown) => error);
    assertDriftError(caught, "costco_graphql");
  });

  it("FidelityNetBenefitsAdapter normalizes 401(k), HSA, and 529 balances/holdings and detects schema drift", async () => {
    const okAdapter = new FidelityNetBenefitsAdapter({
      sessionCookie: "FID_SESS=valid",
      fetch: async () =>
        Response.json({
          plans: [
            {
              planId: "nb-401k-1",
              planName: "Employer 401(k) Plan",
              planType: "401K",
              accountNumber: "401009988",
              totalBalance: 145_000.5,
              vestedBalance: 140_000,
              asOfDate: "2026-04-15T20:00:00Z",
              positions: [
                {
                  fundCode: "FXAIX",
                  ticker: "FXAIX",
                  fundName: "Fidelity 500 Index Fund",
                  assetClass: "MUTUAL_FUND",
                  shares: 725.0025,
                  unitPrice: 200,
                  marketValue: 145_000.5,
                },
              ],
            },
            {
              planId: "nb-hsa-1",
              planName: "Fidelity HSA",
              planType: "HSA",
              totalBalance: 12_500,
              asOfDate: "2026-04-15T20:00:00Z",
              positions: [],
            },
            {
              planId: "nb-529-1",
              planName: "WA 529 Plan",
              planType: "529",
              totalBalance: 8500,
              asOfDate: "2026-04-15T20:00:00Z",
              positions: [],
            },
          ],
        }),
    });

    const syncRes = await okAdapter.syncAccountsAndTransactions();
    expect(syncRes.accounts.map((a) => a.type)).toEqual([
      "retirement_401k",
      "hsa",
      "education_529",
    ]);
    expect(syncRes.holdings?.[0]?.security.symbol).toBe("FXAIX");
    expect(syncRes.holdings?.[0]?.marketValueCents).toBe(14_500_050);

    const driftedAdapter = new FidelityNetBenefitsAdapter({
      sessionCookie: "FID_SESS=valid",
      fetch: async () =>
        Response.json({
          plans: [
            {
              planId: "nb-401k-1",
              planName: "Employer 401(k) Plan",
              planType: "401K",
              totalBalance: "$145,000.50",
              asOfDate: "2026-04-15T20:00:00Z",
              positions: [],
            },
          ],
        }),
    });

    const caught = await driftedAdapter
      .syncHoldings()
      .catch((error: unknown) => error);
    assertDriftError(caught, "fidelity_netbenefits");
  });
});
