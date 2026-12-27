import { describe, expect, it } from "vitest";
import { WalletFeedHmacAdapter } from "./adapters/walletfeed.ts";
import { ConnectorAuthError, ConnectorDriftError } from "./ports/types.ts";

describe("WalletFeedHmacAdapter", () => {
  const secret = "whsec_test_walletfeed_secret_key_9f8e7d6c";
  const adapter = new WalletFeedHmacAdapter({ webhookSecret: secret });

  const appleCardPayload = JSON.stringify({
    eventId: "evt_apple_001",
    timestamp: "2026-04-15T19:00:00Z",
    account: {
      id: "apple-card-1",
      kind: "apple_card",
      name: "Apple Card",
      mask: "1234",
      currency: "USD",
      currentBalanceCents: -25_430,
      availableBalanceCents: 974_570,
      creditLimitCents: 1_000_000,
    },
    transactions: [
      {
        id: "tx-apple-1",
        postedDate: "2026-04-15",
        amountCents: -1299,
        currency: "USD",
        merchantName: "Apple Services",
        statementDescription: "APPLE.COM/BILL",
        pending: false,
        category: "subscriptions",
      },
    ],
  });

  it("accepts valid HMAC-SHA256 signatures (raw hex and sha256= prefixed) and normalizes payload", () => {
    const hexSig = adapter.computeSignatureHex(appleCardPayload);
    expect(adapter.verifySignature(appleCardPayload, hexSig)).toBe(true);
    expect(adapter.verifySignature(appleCardPayload, `sha256=${hexSig}`)).toBe(
      true,
    );

    const result = adapter.parseWebhookPayload(
      appleCardPayload,
      `sha256=${hexSig}`,
      { accountId: "acct-apple-card" },
    );

    expect(result.adapterKey).toBe("walletfeed");
    expect(result.tier).toBe(2);
    expect(result.accounts).toHaveLength(1);
    expect(result.accounts[0]?.type).toBe("credit_card");
    expect(result.accounts[0]?.institutionName).toBe("Apple / Goldman Sachs");
    expect(result.balances[0]?.currentCents).toBe(-25_430);
    expect(result.transactions).toHaveLength(1);
    expect(result.transactions[0]?.amountCents).toBe(-1299);
    expect(result.transactions[0]?.dedupHash).toMatch(/^[a-f0-9]{64}$/u);
  });

  it("normalizes Apple Savings and Apple Cash account types", () => {
    const savingsBody = JSON.stringify({
      eventId: "evt_savings_001",
      timestamp: "2026-04-15T19:00:00Z",
      account: {
        id: "apple-savings-1",
        kind: "apple_savings",
        name: "Apple Savings",
        currentBalanceCents: 1_250_000,
      },
      transactions: [],
    });
    const cashBody = JSON.stringify({
      eventId: "evt_cash_001",
      timestamp: "2026-04-15T19:00:00Z",
      account: {
        id: "apple-cash-1",
        kind: "apple_cash",
        name: "Apple Cash",
        currentBalanceCents: 4500,
      },
      transactions: [],
    });

    const savingsResult = adapter.parseWebhookPayload(
      savingsBody,
      adapter.computeSignatureHex(savingsBody),
    );
    const cashResult = adapter.parseWebhookPayload(
      cashBody,
      adapter.computeSignatureHex(cashBody),
    );

    expect(savingsResult.accounts[0]?.type).toBe("savings");
    expect(cashResult.accounts[0]?.type).toBe("cash");
    expect(cashResult.accounts[0]?.institutionName).toBe(
      "Apple Cash / Green Dot",
    );
  });

  it("rejects tampered webhook body with ConnectorAuthError", () => {
    const validSig = adapter.computeSignatureHex(appleCardPayload);
    const tamperedBody = appleCardPayload.replace("-1299", "-99999");

    expect(adapter.verifySignature(tamperedBody, validSig)).toBe(false);
    expect(() => adapter.parseWebhookPayload(tamperedBody, validSig)).toThrow(
      ConnectorAuthError,
    );
  });

  it("rejects missing, empty, or malformed signature headers with ConnectorAuthError", () => {
    expect(adapter.verifySignature(appleCardPayload, undefined)).toBe(false);
    expect(adapter.verifySignature(appleCardPayload, null)).toBe(false);
    expect(adapter.verifySignature(appleCardPayload, "")).toBe(false);
    expect(adapter.verifySignature(appleCardPayload, "sha256=not-hex")).toBe(
      false,
    );

    expect(() =>
      adapter.parseWebhookPayload(appleCardPayload, undefined),
    ).toThrow(ConnectorAuthError);
    expect(() => adapter.parseWebhookPayload(appleCardPayload, null)).toThrow(
      ConnectorAuthError,
    );
  });

  it("throws ConnectorDriftError when signed payload violates strict Zod schema", () => {
    const mutatedBody = JSON.stringify({
      eventId: "evt_bad",
      timestamp: "2026-04-15T19:00:00Z",
      account: {
        id: "apple-card-1",
        kind: "apple_card",
        name: "Apple Card",
      },
      transactions: [],
    });
    const sig = adapter.computeSignatureHex(mutatedBody);

    expect(() => adapter.parseWebhookPayload(mutatedBody, sig)).toThrow(
      ConnectorDriftError,
    );
  });
});
