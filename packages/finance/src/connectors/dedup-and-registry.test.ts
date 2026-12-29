import { describe, expect, it } from "vitest";
import { RobinhoodGoldAdapter } from "./adapters/robinhood-gold.ts";
import { SimpleFinAdapter } from "./adapters/simplefin.ts";
import { TellerAdapter } from "./adapters/teller.ts";
import { WalletFeedHmacAdapter } from "./adapters/walletfeed.ts";
import { YahooEodPriceAdapter } from "./adapters/yahoo-eod.ts";
import { computeDedupHash, normalizeMerchantForDedup } from "./ports/dedup.ts";
import type { FetchLike } from "./ports/interfaces.ts";
import { ConnectorRegistry } from "./ports/registry.ts";

function requestUrl(input: string | URL | Request): string {
  if (typeof input === "string") return input;
  if (input instanceof URL) return input.toString();
  return input.url;
}

const simpleFinSwapFetch: FetchLike = async () =>
  Response.json({
    errors: [],
    accounts: [
      {
        org: { name: "Robinhood Credit" },
        id: "sfin-acct-1",
        name: "Robinhood Gold Card",
        currency: "USD",
        balance: "-142.50",
        "balance-date": 1_776_297_600,
        transactions: [
          {
            id: "sfin-tx-991",
            posted: Math.floor(Date.parse("2026-04-15T12:00:00Z") / 1000),
            amount: "-142.50",
            description: "COSTCO WHSE #0110",
            payee: "COSTCO WHSE #0110",
          },
        ],
      },
    ],
  });

const tellerSwapFetch: FetchLike = async (input) => {
  const url = requestUrl(input);
  if (url.endsWith("/accounts")) {
    return Response.json([
      {
        id: "teller-acct-1",
        name: "Robinhood Gold Card",
        type: "credit",
        subtype: "credit_card",
        currency: "USD",
        last_four: "4242",
        institution: { id: "robinhood", name: "Robinhood Credit" },
      },
    ]);
  }
  if (url.endsWith("/balances")) {
    return Response.json({
      account_id: "teller-acct-1",
      ledger: "-142.50",
      available: "9857.50",
    });
  }
  return Response.json([
    {
      id: "teller-tx-882",
      account_id: "teller-acct-1",
      date: "2026-04-15",
      description: "COSTCO WHSE #0110 SEATTLE WA",
      amount: "-142.50",
      status: "posted",
      details: {
        category: "shopping",
        counterparty: { name: "Costco Whse 0110" },
      },
    },
  ]);
};

const rhGoldSwapFetch: FetchLike = async () =>
  Response.json({
    data: {
      creditAccount: {
        id: "rh-gold-acct-1",
        name: "Robinhood Gold Card",
        lastFour: "4242",
        currencyCode: "USD",
        balances: {
          currentMicro: -142_500_000,
          availableMicro: 9_857_500_000,
          creditLimitMicro: 10_000_000_000,
          asOf: "2026-04-15T20:00:00Z",
        },
        transactionSearch: {
          edges: [
            {
              node: {
                id: "rh-tx-773",
                amountMicro: -142_500_000,
                currencyCode: "USD",
                merchantName: "Costco Whse #0110",
                statementDescription: "COSTCO WHSE #0110",
                postedDate: "2026-04-15T18:45:00Z",
                status: "POSTED",
              },
            },
          ],
        },
      },
    },
  });

describe("computeDedupHash & cross-adapter continuity", () => {
  it("normalizes merchant names across processor prefixes and punctuation", () => {
    expect(normalizeMerchantForDedup("SQ *BLUE BOTTLE COFFEE")).toBe(
      "blue bottle coffee",
    );
    expect(normalizeMerchantForDedup("Blue Bottle Coffee")).toBe(
      "blue bottle coffee",
    );
    expect(normalizeMerchantForDedup("COSTCO WHSE #0110")).toBe(
      "costco whse 0110",
    );
  });

  it("produces identical SHA-256 dedupHash across SimpleFIN -> Teller -> Robinhood Gold GraphQL", async () => {
    const canonicalAccountId = "acct-rh-gold-primary";

    const simpleFin = new SimpleFinAdapter({
      accessUrl: "https://user:pass@bridge.simplefin.org/simplefin",
      fetch: simpleFinSwapFetch,
    });
    const teller = new TellerAdapter({
      accessToken: "test-teller-token",
      fetch: tellerSwapFetch,
    });
    const rhGold = new RobinhoodGoldAdapter({
      bearerToken: "test-rh-token",
      fetch: rhGoldSwapFetch,
    });

    const [sfinRes, tellerRes, rhRes] = await Promise.all([
      simpleFin.syncAccountsAndTransactions({ accountId: canonicalAccountId }),
      teller.syncAccountsAndTransactions({ accountId: canonicalAccountId }),
      rhGold.syncAccountsAndTransactions({ accountId: canonicalAccountId }),
    ]);

    const sfinHash = sfinRes.transactions[0]?.dedupHash;
    const tellerHash = tellerRes.transactions[0]?.dedupHash;
    const rhHash = rhRes.transactions[0]?.dedupHash;

    expect(sfinHash).toMatch(/^[a-f0-9]{64}$/u);
    expect(sfinHash).toBe(tellerHash);
    expect(tellerHash).toBe(rhHash);
  });

  it("uses externalHint to disambiguate otherwise identical same-day transactions", () => {
    const hashA = computeDedupHash({
      accountId: "acct-1",
      postedDate: "2026-04-15",
      amountCents: -500,
      merchantOrStatement: "Blue Bottle Coffee",
      externalHint: "auth-001",
    });
    const hashB = computeDedupHash({
      accountId: "acct-1",
      postedDate: "2026-04-15",
      amountCents: -500,
      merchantOrStatement: "Blue Bottle Coffee",
      externalHint: "auth-002",
    });
    expect(hashA).not.toBe(hashB);
  });
});

describe("ConnectorRegistry per-account hot-swap", () => {
  it("registers providers and hot-swaps per-account bindings cleanly", () => {
    const registry = new ConnectorRegistry();

    const simpleFin = new SimpleFinAdapter({
      accessUrl: "https://user:pass@bridge.simplefin.org/simplefin",
    });
    const teller = new TellerAdapter({ accessToken: "teller-token" });
    const rhGold = new RobinhoodGoldAdapter({ bearerToken: "rh-token" });
    const walletFeed = new WalletFeedHmacAdapter({
      webhookSecret: "test-webhook-secret",
    });
    const yahoo = new YahooEodPriceAdapter();

    registry
      .registerSyncProvider(simpleFin)
      .registerSyncProvider(teller)
      .registerSyncProvider(rhGold)
      .registerWebhookAdapter(walletFeed)
      .registerPriceProvider(yahoo);

    expect(registry.listSyncAdapterKeys()).toEqual([
      "simplefin",
      "teller",
      "robinhood_gold",
    ]);
    expect(registry.listWebhookAdapterKeys()).toEqual(["walletfeed"]);
    expect(registry.listPriceAdapterKeys()).toEqual(["yahoo_eod"]);

    const initialBind = registry.bindAccountSyncProvider(
      "acct-gold",
      "simplefin",
    );
    expect(initialBind).toEqual({
      accountId: "acct-gold",
      previousAdapterKey: undefined,
      currentAdapterKey: "simplefin",
    });
    expect(registry.getSyncProviderForAccount("acct-gold").adapterKey).toBe(
      "simplefin",
    );

    const swap1 = registry.swapAccountSyncProvider("acct-gold", "teller");
    expect(swap1).toEqual({
      accountId: "acct-gold",
      previousAdapterKey: "simplefin",
      currentAdapterKey: "teller",
    });
    expect(registry.getSyncProviderForAccount("acct-gold").adapterKey).toBe(
      "teller",
    );

    const swap2 = registry.swapAccountSyncProvider(
      "acct-gold",
      "robinhood_gold",
    );
    expect(swap2).toEqual({
      accountId: "acct-gold",
      previousAdapterKey: "teller",
      currentAdapterKey: "robinhood_gold",
    });
    expect(registry.getSyncProviderForAccount("acct-gold").adapterKey).toBe(
      "robinhood_gold",
    );

    expect(registry.listAccountBindings().sync).toEqual({
      "acct-gold": "robinhood_gold",
    });

    expect(() =>
      registry.swapAccountSyncProvider("acct-gold", "nonexistent"),
    ).toThrow(/not registered/u);
    expect(() => registry.getSyncProviderForAccount("unbound-acct")).toThrow(
      /No SyncProvider bound/u,
    );
  });
});
