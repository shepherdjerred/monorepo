import { describe, expect, it } from "vitest";
import { SimpleFinAdapter } from "./adapters/simplefin.ts";
import { SnapTradeAdapter } from "./adapters/snaptrade.ts";
import { WalletFeedHmacAdapter } from "./adapters/walletfeed.ts";
import { YahooEodPriceAdapter } from "./adapters/yahoo-eod.ts";
import { computeDedupHash, normalizeMerchantForDedup } from "./ports/dedup.ts";
import type { FetchLike } from "./ports/interfaces.ts";
import { ConnectorRegistry } from "./ports/registry.ts";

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

  it("ignores processor prefixes and punctuation in the SHA-256 hash", async () => {
    const { transactions } = await new SimpleFinAdapter({
      accessUrl: "https://user:pass@bridge.simplefin.org/simplefin",
      fetch: simpleFinSwapFetch,
    }).syncAccountsAndTransactions({ accountId: "acct-primary" });

    expect(transactions[0]?.dedupHash).toBe(
      computeDedupHash({
        accountId: "acct-primary",
        postedDate: "2026-04-15",
        amountCents: -14_250,
        merchantOrStatement: "Costco Whse 0110",
      }),
    );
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
    const snapTrade = new SnapTradeAdapter({
      clientId: "test-client",
      consumerKey: "test-key",
    });
    const walletFeed = new WalletFeedHmacAdapter({
      webhookSecret: "test-webhook-secret",
    });
    const yahoo = new YahooEodPriceAdapter();

    registry
      .registerSyncProvider(simpleFin)
      .registerSyncProvider(snapTrade)
      .registerWebhookAdapter(walletFeed)
      .registerPriceProvider(yahoo);

    expect(registry.listSyncAdapterKeys()).toEqual(["simplefin", "snaptrade"]);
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

    expect(registry.swapAccountSyncProvider("acct-gold", "snaptrade")).toEqual({
      accountId: "acct-gold",
      previousAdapterKey: "simplefin",
      currentAdapterKey: "snaptrade",
    });
    expect(registry.getSyncProviderForAccount("acct-gold").adapterKey).toBe(
      "snaptrade",
    );

    expect(registry.listAccountBindings().sync).toEqual({
      "acct-gold": "snaptrade",
    });

    expect(() =>
      registry.swapAccountSyncProvider("acct-gold", "nonexistent"),
    ).toThrow(/not registered/u);
    expect(() => registry.getSyncProviderForAccount("unbound-acct")).toThrow(
      /No SyncProvider bound/u,
    );
  });
});
