import type { AccountType } from "#generated/prisma/client.ts";
import type {
  ConnectorDriftSignal,
  NormalizedAccount,
} from "@shepherdjerred/finance/connectors/ports/types.ts";
import { PrismaFinanceStore } from "@shepherdjerred/finance/server/prisma-store.ts";
import { createFakeFinancePrisma } from "@shepherdjerred/finance/server/testing/fake-prisma.ts";
import { describe, expect, it } from "vitest";
import type { SourceId } from "./source-health.ts";

const NOW = new Date("2030-04-20T20:00:00.000Z");

function setup(sources?: readonly SourceId[]) {
  const clock = { now: NOW };
  const fake = createFakeFinancePrisma();
  const store = new PrismaFinanceStore(fake.prisma, {
    clock: () => clock.now,
    ...(sources === undefined ? {} : { sources }),
  });
  const account = (name: string, type: AccountType, balanceCents = 0n) =>
    fake.prisma.account.create({
      data: { name, type, isAsset: type !== "credit_card", balanceCents },
    });
  const sync = (
    accounts: readonly NormalizedAccount[],
    driftSignals: readonly ConnectorDriftSignal[] = [],
  ) =>
    store.ingestConnectorSyncResult("snaptrade", {
      adapterKey: "snaptrade",
      tier: 1,
      syncedAt: clock.now.toISOString(),
      accounts: [...accounts],
      balances: [],
      transactions: [],
      warnings: [],
      driftSignals: [...driftSignals],
    });
  const source = async (name: string) => {
    const rows = await store.listSources();
    return rows.find((row) => row.name === name);
  };
  const purchase = (id: string, amount: number, occurredAt: string) =>
    store.ingestWalletFeed({
      id,
      merchant: "Example Shop",
      amount,
      accountId: "Example Card",
      occurredAt,
    });
  return { clock, fake, store, account, sync, source, purchase };
}

function brokerage(
  over: Partial<NormalizedAccount> & {
    readonly cents?: number;
    readonly asOf?: string;
  } = {},
): NormalizedAccount {
  const { cents = 500_000, asOf = NOW.toISOString(), ...rest } = over;
  return {
    externalId: "snap-1",
    institutionName: "Example Brokerage",
    name: "Retirement Plan",
    type: "retirement_401k",
    currency: "USD",
    adapterKey: "snaptrade",
    balance: {
      accountExternalId: "snap-1",
      currentCents: cents,
      currency: "USD",
      asOf,
    },
    ...rest,
  };
}

describe("new accounts", () => {
  it("holds one back until it is merged, then feeds the account with the history", async () => {
    const { store, account, sync, source } = setup();
    const known = await account("Example 401(k)", "retirement", 480_000n);

    await sync([brokerage()]);
    expect(await store.accounts.overview()).toMatchObject({ netWorth: 4800 });
    expect(await source("Example Brokerage")).toMatchObject({
      detail: "Not counted yet: Retirement Plan",
    });

    const records = await store.accountAdmin.list();
    const held = records.find((row) => row.name === "Retirement Plan");
    if (held === undefined) throw new Error("Expected the new account");
    await store.accountAdmin.merge({ fromId: held.id, intoId: known.id });
    await sync([brokerage({ cents: 510_000 })]);

    const { groups, netWorth } = await store.accounts.overview();
    expect(
      groups.flatMap((group) => group.accounts).map((row) => row.name),
    ).toEqual(["Example 401(k)"]);
    expect(netWorth).toBe(5100);
    expect(await source("Example Brokerage")).toMatchObject({
      status: "connected",
      detail: null,
      accounts: ["Example 401(k)"],
    });
  });

  it("does not follow a merge that was undone", async () => {
    const { fake, store, account, sync } = setup();
    const known = await account("Known", "retirement", 100n);
    await sync([brokerage()]);
    const held = [...fake.state.accounts.values()].find(
      (row) => row.externalId === "snap-1",
    );
    if (held === undefined) throw new Error("Expected the new account");
    await store.accountAdmin.merge({ fromId: held.id, intoId: known.id });
    await store.accountAdmin.setStatus({
      id: held.id,
      status: "active",
      reason: "Separate account",
    });
    await sync([brokerage({ cents: 700 })]);
    expect(fake.state.accounts.get(held.id)?.balanceCents).toBe(700n);
    expect(fake.state.accounts.get(known.id)?.balanceCents).toBe(100n);
  });
});

describe("source health", () => {
  it("needs a login only at the institution that lost it, and recovers", async () => {
    const { account, sync, source } = setup();
    await account("Retirement Plan", "retirement");
    await account("Other", "investment");
    const other = brokerage({
      externalId: "snap-2",
      name: "Other",
      institutionName: "Second Broker",
    });
    await sync(
      [brokerage(), other],
      [
        {
          kind: "needs_auth",
          adapterKey: "snaptrade",
          institutionName: "Example Brokerage",
          message: "Reconnect it",
          detectedAt: NOW.toISOString(),
        },
      ],
    );
    expect(await source("Example Brokerage")).toMatchObject({
      status: "needs_login",
      detail: "Reconnect it",
    });
    expect(await source("Second Broker")).toMatchObject({
      status: "connected",
    });

    await sync([brokerage(), other]);
    expect(await source("Example Brokerage")).toMatchObject({
      status: "connected",
    });
  });

  it("needs a login at every institution that lost it, even with no accounts", async () => {
    const { sync, source } = setup();
    const names = ["Example Brokerage", "Second Broker"];
    await sync(
      [],
      names.map((institutionName) => ({
        kind: "needs_auth" as const,
        adapterKey: "snaptrade",
        institutionName,
        message: "Reconnect it",
        detectedAt: NOW.toISOString(),
      })),
    );
    for (const name of names) {
      expect(await source(name)).toMatchObject({ status: "needs_login" });
    }
  });

  it("is out of date when a working source repeats an old balance", async () => {
    const { account, sync, source } = setup();
    await account("Retirement Plan", "retirement");
    await sync([brokerage({ asOf: "2030-04-10T00:00:00.000Z" })]);
    expect(await source("Example Brokerage")).toMatchObject({
      status: "stale",
      detail: "Old balance: Retirement Plan",
    });
  });

  it("is out of date when syncs stop, and failing when one breaks", async () => {
    const { clock, store, account, sync, source } = setup();
    await account("Retirement Plan", "retirement");
    await sync([brokerage()]);
    clock.now = new Date("2030-04-23T20:00:00.000Z");
    expect(await source("Example Brokerage")).toMatchObject({
      status: "stale",
    });
    await store.recordSourceFailure("snaptrade", {
      kind: "failing",
      message: "HTTP 503",
    });
    expect(await source("Example Brokerage")).toMatchObject({
      status: "failing",
      detail: "HTTP 503",
      lastSuccessAt: NOW.toISOString(),
    });
  });

  it("never calls an unused or silent source connected", async () => {
    const { store } = setup(["simplefin"]);
    const rows = await store.listSources();
    expect(rows.map((row) => [row.provider, row.status])).toEqual([
      ["simplefin", "stale"],
      ["snaptrade", "not_configured"],
      ["walletfeed", "not_configured"],
    ]);
  });
});

describe("estimated balances", () => {
  it("adds later purchases to the last known balance until it is corrected", async () => {
    const { fake, store, account, purchase } = setup();
    const card = await account("Example Card", "credit_card", -10_000n);
    const { setBalance } = store.accountAdmin;
    await setBalance({
      id: card.id,
      balanceCents: -10_000n,
      date: "2030-04-18",
    });
    await purchase("w1", -5, "2030-04-17");
    await purchase("w2", -20, "2030-04-19");
    await purchase("w3", 50, "2030-04-20");
    const balance = () => fake.state.accounts.get(card.id)?.balanceCents;
    expect(balance()).toBe(-7000n);

    await setBalance({
      id: card.id,
      balanceCents: -9000n,
      date: "2030-04-19",
    });
    expect(balance()).toBe(-4000n);
  });

  it("follows a purchase whose amount changes when it posts", async () => {
    const { fake, store, account, purchase } = setup();
    const card = await account("Example Card", "credit_card");
    await store.accountAdmin.setBalance({
      id: card.id,
      balanceCents: 0n,
      date: "2030-04-18",
    });
    await purchase("w1", -20, "2030-04-19");
    await store.ingestWalletFeed({
      id: "w1",
      merchant: "Example Shop",
      amount: -24,
      accountId: "Example Card",
      occurredAt: "2030-04-19",
      isUpdate: true,
    });
    expect(fake.state.accounts.get(card.id)?.balanceCents).toBe(-2400n);
  });

  it("leaves a charge held item by item alone when an update arrives", async () => {
    const { fake, store, account } = setup();
    const card = await account("Example Card", "credit_card");
    for (const [id, amountCents] of [
      ["a", -300n],
      ["b", -400n],
    ] as const) {
      await fake.prisma.transaction.create({
        data: {
          accountId: card.id,
          date: new Date("2030-04-19T00:00:00.000Z"),
          amountCents,
          merchantName: "Example Shop",
          originalStatement: "EXAMPLE SHOP 001",
          needsReview: false,
          dedupHash: id,
        },
      });
    }
    const update = (amount: number) =>
      store.ingestWalletFeed({
        id: "w1",
        merchant: "Example Shop",
        amount,
        accountId: "Example Card",
        occurredAt: "2030-04-19",
        isUpdate: true,
      });
    const rows = () =>
      [...fake.state.transactions.values()].map((row) => [
        row.amountCents,
        row.needsReview,
      ]);
    await update(-7);
    expect(rows()).toEqual([
      [-300n, false],
      [-400n, false],
    ]);
    await update(-8);
    expect(rows()).toEqual([
      [-300n, true],
      [-400n, true],
    ]);
  });

  it("turns into a credit when more comes back than was owed", async () => {
    const { store, account, purchase } = setup();
    const card = await account("Example Card", "credit_card");
    await store.accountAdmin.setBalance({
      id: card.id,
      balanceCents: -1000n,
      date: "2030-04-18",
    });
    await purchase("w1", 40, "2030-04-19");
    expect(await store.accounts.overview()).toMatchObject({
      netWorth: 30,
      owned: 30,
      owed: 0,
    });
  });

  it("leaves an account with no known balance alone", async () => {
    const { fake, account, purchase } = setup();
    const card = await account("Example Card", "credit_card", -300n);
    await purchase("w1", -20, "2030-04-19");
    expect(fake.state.accounts.get(card.id)?.balanceCents).toBe(-300n);
  });
});

async function typedOver(typedOn: string) {
  const kit = setup();
  const { fake, store, account, sync } = kit;
  const { id } = await account("Retirement Plan", "investment");
  await sync([brokerage({ cents: 100_000, asOf: "2030-04-01T20:00:00Z" })]);
  await store.accountAdmin.setBalance({
    id,
    balanceCents: 500_000n,
    date: typedOn,
  });
  const read = async (cents: number, asOf: string) => {
    await sync([brokerage({ cents, asOf })]);
    const { netWorth } = await store.accounts.overview();
    const { months } = await store.months.list();
    return {
      account: fake.state.accounts.get(id)?.balanceCents,
      netWorth,
      chart: months.at(-1)?.netWorth,
    };
  };
  return { ...kit, id, read };
}

async function splitPurchase() {
  const kit = setup();
  const { fake, store, account, purchase } = kit;
  await account("Example Card", "credit_card");
  const { transactionId: id } = await purchase("w1", -50, "2030-04-19");
  for (const name of ["Groceries", "Pets"]) {
    await fake.prisma.category.upsert({
      where: { name },
      update: {},
      create: { name, type: "expense", groupId: "none" },
    });
  }
  await store.edits.saveSplits({
    id,
    splits: [
      { id: "1", item: "Apples", sku: "", category: "Groceries", amount: 20 },
      { id: "2", item: "Cat food", sku: "", category: "Pets", amount: 30 },
    ],
  });
  await store.edits.approve(id);
  const update = (amount: number, occurredAt: string) =>
    store.ingestWalletFeed({
      id: "w1",
      merchant: "Example Shop",
      amount,
      accountId: "Example Card",
      occurredAt,
      isUpdate: true,
    });
  const spent = async (month: string) => {
    const found = await store.months.get(month);
    return found?.spending;
  };
  return { ...kit, id, update, spent };
}

describe("an update to a split purchase", () => {
  it("takes the items to another day", async () => {
    const { store, id, update, spent } = await splitPurchase();
    await update(-50, "2030-03-31");
    expect(await spent("2030-03")).toBe(50);
    expect(await spent("2030-04")).toBe(0);
    const row = await store.transactions.get(id);
    expect(row).toMatchObject({ status: "approved" });
    expect(row?.splits).toHaveLength(2);
  });

  it("counts the new amount, and leaves the items to a person", async () => {
    const { store, id, update, spent } = await splitPurchase();
    await update(-60, "2030-04-19");
    expect(await spent("2030-04")).toBe(60);
    const row = await store.transactions.get(id);
    expect(row).toMatchObject({
      status: "review",
      amount: -60,
      note: "Items before the amount changed: Apples $20.00 (Groceries), Cat food $30.00 (Pets)",
    });
    expect(row?.splits ?? []).toEqual([]);
    expect(row?.reason).toContain("from $50.00 to $60.00");
    // Nothing else may settle it.
    const { transactions } = await store.grooming.readInput();
    expect(transactions).toEqual([]);
    expect(await store.edits.acceptUsual([id])).toMatchObject({ ids: [] });
  });
});

describe("a category somebody chose", () => {
  it("outlives an update, also after they flag the purchase", async () => {
    const { store, account, purchase } = setup();
    await account("Example Card", "credit_card");
    const { transactionId: id } = await purchase("w1", -50, "2030-04-19");
    const update = (category: string) =>
      store.ingestWalletFeed({
        id: "w1",
        merchant: "Example Shop",
        amount: -50,
        category,
        accountId: "Example Card",
        occurredAt: "2030-04-19",
        isUpdate: true,
      });
    // Until then, the source may correct itself.
    await update("Groceries");
    await update("Pets");
    expect(await store.transactions.get(id)).toMatchObject({
      category: "Pets",
    });
    await store.edits.setCategory({ id, category: "Groceries" });
    await update("Pets");
    await store.edits.setFlagged({ id, flagged: true });
    await store.edits.setFlagged({ id, flagged: false });
    await update("Pets");
    expect(await store.transactions.get(id)).toMatchObject({
      category: "Groceries",
      status: "review",
    });
  });
});

describe("a balance typed in", () => {
  const typed = { account: 500_000n, netWorth: 5000, chart: 5000 };

  it("stays when the source repeats an older one", async () => {
    const { store, id, read } = await typedOver("2030-04-20");
    expect(await read(100_000, "2030-04-01T20:00:00Z")).toEqual(typed);
    // One it had not sent before is history, not today's balance.
    expect(await read(120_000, "2030-04-10T20:00:00Z")).toEqual(typed);
    expect(await store.accounts.get(id)).toMatchObject({
      balance: 5000,
      origin: "entered",
      asOf: "2030-04-20",
    });
  });

  it("stays when the source read its own earlier that day", async () => {
    const { read } = await typedOver("2030-04-20");
    expect(await read(100_000, "2030-04-20T15:00:00Z")).toEqual(typed);
  });

  it("gives way to a newer one", async () => {
    const newer = { account: 700_000n, netWorth: 7000, chart: 7000 };
    const sameDay = await typedOver("2030-04-20");
    sameDay.clock.now = new Date("2030-04-20T23:00:00Z");
    expect(await sameDay.read(700_000, "2030-04-20T22:00:00Z")).toEqual(newer);
    const nextDay = await typedOver("2030-04-19");
    expect(await nextDay.read(700_000, "2030-04-20T19:00:00Z")).toEqual(newer);
  });
});
