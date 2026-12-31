import type { NormalizedBalance } from "@shepherdjerred/finance/connectors/ports/types.ts";
import {
  createTestLedger,
  LEDGER_NOW,
} from "@shepherdjerred/finance/server/testing/ledger.ts";
import { describe, expect, it } from "vitest";

type Ledger = ReturnType<typeof createTestLedger>;

function sync(l: Ledger, name: string, balance: Partial<NormalizedBalance>) {
  return l.store.ingestConnectorSyncResult("simplefin", {
    adapterKey: "simplefin",
    tier: 1,
    syncedAt: LEDGER_NOW.toISOString(),
    accounts: [
      {
        externalId: name,
        institutionName: "Example Bank",
        name,
        type: "credit_card",
        currency: "USD",
        adapterKey: "simplefin",
        balance: {
          accountExternalId: name,
          currentCents: -100_000,
          currency: "USD",
          asOf: LEDGER_NOW.toISOString(),
          ...balance,
        },
      },
    ],
    balances: [],
    transactions: [],
    warnings: [],
    driftSignals: [],
  });
}

async function cardOf(l: Ledger, id: string) {
  const account = await l.store.accounts.get(id);
  return account?.card;
}

const NO_LIMIT = {
  owed: 1000,
  credit: 0,
  use: null,
  limitSource: null,
  limitAsOf: null,
  reportedAvailable: null,
};

describe("a card's limit", () => {
  it("is unknown until somebody says, and then dated", async () => {
    const l = createTestLedger();
    const id = await l.account("Card", "credit_card", -100_000n);
    expect(await cardOf(l, id)).toEqual(NO_LIMIT);
    await l.store.accountAdmin.setLimit({
      id,
      limitCents: 400_000n,
      date: "2030-04-02",
    });
    expect(await cardOf(l, id)).toEqual({
      ...NO_LIMIT,
      use: { limit: 4000, available: 3000, usedBps: 2500 },
      limitSource: "manual",
      limitAsOf: "2030-04-02",
    });
    expect(l.state.audits.at(-1)).toMatchObject({
      action: "account.set_limit",
      before: { limitCents: null },
      after: { limitCents: "400000" },
    });
    await l.store.accountAdmin.setLimit({
      id,
      limitCents: null,
      date: "2030-04-03",
    });
    expect(await cardOf(l, id)).toEqual(NO_LIMIT);
  });

  it("is only for cards, and never from the future", async () => {
    const l = createTestLedger();
    const bank = await l.account("Bank", "checking", 0n);
    const card = await l.account("Card", "credit_card", 0n);
    const set = (id: string, date: string) =>
      l.store.accountAdmin.setLimit({ id, limitCents: 1n, date });
    await expect(set(bank, "2030-04-01")).rejects.toThrow("not a credit card");
    await expect(set(card, "2030-04-21")).rejects.toThrow("future");
  });

  it("comes from a source that sends it, over one typed in", async () => {
    const l = createTestLedger();
    const id = await l.account("Card", "credit_card", 0n);
    await l.store.accountAdmin.setLimit({
      id,
      limitCents: 400_000n,
      date: "2030-04-02",
    });
    await sync(l, "Card", {});
    expect(await cardOf(l, id)).toMatchObject({ limitSource: "manual" });
    await sync(l, "Card", { limitCents: 500_000 });
    expect(await cardOf(l, id)).toMatchObject({
      use: { limit: 5000, usedBps: 2000 },
      limitSource: "reported",
      limitAsOf: "2030-04-20",
    });
  });

  it("keeps one typed in over an older one from a source", async () => {
    const l = createTestLedger();
    const id = await l.account("Card", "credit_card", 0n);
    await l.store.accountAdmin.setLimit({
      id,
      limitCents: 400_000n,
      date: "2030-04-20",
    });
    await sync(l, "Card", {
      limitCents: 500_000,
      asOf: "2030-04-01T20:00:00.000Z",
    });
    expect(await cardOf(l, id)).toMatchObject({
      limitSource: "manual",
      limitAsOf: "2030-04-20",
    });
  });

  it("is not worked out from what a source calls available", async () => {
    const l = createTestLedger();
    const id = await l.account("Card", "credit_card", 0n);
    await sync(l, "Card", { availableCents: 300_000 });
    expect(l.state.accounts.get(id)?.availableCents).toBe(300_000n);
    expect(await cardOf(l, id)).toEqual({
      ...NO_LIMIT,
      reportedAvailable: 3000,
    });
    // It went with the synced balance, so a new balance retires it.
    await l.store.accountAdmin.setBalance({
      id,
      balanceCents: -50_000n,
      date: "2030-04-20",
    });
    expect(await cardOf(l, id)).toMatchObject({ reportedAvailable: null });
  });
});

describe("all cards together", () => {
  it("compares only the ones with a limit", async () => {
    const l = createTestLedger();
    const first = await l.account("First", "credit_card", -100_000n);
    const second = await l.account("Second", "credit_card", -20_000n);
    await l.account("Third", "credit_card", -30_000n);
    await l.account("Old", "credit_card", -5000n, "closed");
    const before = await l.store.accounts.overview();
    expect(before.cards).toEqual({ cards: 3, owed: 1500, known: null });
    for (const id of [first, second]) {
      await l.store.accountAdmin.setLimit({
        id,
        limitCents: 200_000n,
        date: "2030-04-01",
      });
    }
    const { cards } = await l.store.accounts.overview();
    expect(cards).toEqual({
      cards: 3,
      owed: 1500,
      known: {
        cards: 2,
        owed: 1200,
        limit: 4000,
        available: 2800,
        usedBps: 3000,
      },
    });
  });

  it("uses nothing of a card the bank owes money on", async () => {
    const l = createTestLedger();
    const card = await l.account("Card", "credit_card", 3000n);
    const other = await l.account("Other", "credit_card", -10_000n);
    for (const id of [card, other]) {
      await l.store.accountAdmin.setLimit({
        id,
        limitCents: 100_000n,
        date: "2030-04-01",
      });
    }
    const use = { limit: 1000, available: 1000, usedBps: 0 };
    expect(await cardOf(l, card)).toMatchObject({ owed: 0, credit: 30, use });
    expect(await l.store.accounts.overview()).toMatchObject({
      netWorth: -70,
      owned: 30,
      owed: 100,
      cards: {
        owed: 100,
        known: { owed: 100, limit: 2000, available: 1900, usedBps: 500 },
      },
    });
  });

  it("is absent without a card", async () => {
    const l = createTestLedger();
    await l.account("Bank", "checking", 100n);
    const overview = await l.store.accounts.overview();
    expect(overview.cards).toBeNull();
  });
});
