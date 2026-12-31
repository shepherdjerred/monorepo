import { PrismaFinanceStore } from "@shepherdjerred/finance/server/prisma-store.ts";
import {
  createTestLedger,
  LEDGER_NOW,
} from "@shepherdjerred/finance/server/testing/ledger.ts";
import { describe, expect, it } from "vitest";
import type { EditResult } from "./edits.ts";

type TestLedger = ReturnType<typeof createTestLedger>;

function undoIdOf(result: EditResult): string {
  if (result.undoId === null) throw new Error("Expected something to undo");
  return result.undoId;
}

async function spentIn(l: TestLedger): Promise<number | undefined> {
  const april = await l.store.months.get("2030-04");
  return april?.spending;
}

async function withPast(merchant: string, categories: readonly string[]) {
  const l = createTestLedger();
  const card = await l.account("Card", "credit_card", 0n);
  for (const [index, category] of categories.entries()) {
    await l.tx({
      accountId: card,
      date: `2030-03-0${String(index + 1)}`,
      amountCents: -1000n,
      category,
      merchant,
      reviewed: true,
    });
  }
  const waiting = (over: Partial<Parameters<TestLedger["tx"]>[0]> = {}) =>
    l.tx({
      accountId: card,
      date: "2030-04-05",
      amountCents: -1200n,
      merchant,
      needsReview: true,
      ...over,
    });
  return { l, card, waiting };
}

describe("setting a category", () => {
  it("files the row as a person's choice and teaches the next suggestion", async () => {
    const { l, waiting } = await withPast("Example Cafe", ["Eating out"]);
    const first = await waiting();
    const second = await waiting({ date: "2030-04-06" });
    const before = await l.store.transactions.queue();
    expect(before.map((item) => item.suggestion)).toEqual([null, null]);

    await l.store.edits.setCategory({ id: first, category: "Eating out" });
    expect(await l.store.transactions.get(first)).toMatchObject({
      category: "Eating out",
      status: "approved",
      filedBy: "person",
    });
    expect(l.state.audits.at(-1)).toMatchObject({
      actor: "workbench",
      action: "transaction.set_category",
      before: { category: null, needsReview: true },
      after: { category: "Eating out" },
    });
    const queue = await l.store.transactions.queue();
    expect(queue.map((item) => [item.transaction.id, item.suggestion])).toEqual(
      [
        [
          second,
          {
            category: "Eating out",
            reason: "You put both earlier ones from here in Eating out.",
            isMatch: true,
            keepsKind: true,
          },
        ],
      ],
    );
  });

  it("dates the decision by the Pacific day", async () => {
    const l = createTestLedger(new Date("2030-04-21T02:00:00.000Z"));
    const id = await l.tx({
      accountId: await l.account("Card", "credit_card", 0n),
      date: "2030-04-05",
      amountCents: -5000n,
      needsReview: true,
    });
    await l.store.edits.approve(id);
    expect(await l.store.transactions.get(id)).toMatchObject({
      filedOn: "2030-04-20",
    });
  });

  it("changes what the money counts as, over an older decision", async () => {
    const l = createTestLedger();
    const bank = await l.account("Bank", "checking", 0n);
    await l.category("Transfer");
    await l.category("Rent");
    const id = await l.tx({
      accountId: bank,
      date: "2030-04-05",
      amountCents: -5000n,
      category: "Rent",
      needsReview: true,
    });
    await l.store.edits.setCategory({ id, category: "Transfer" });
    expect(await spentIn(l)).toBe(0);
    await l.store.edits.setCategory({ id, category: "Rent" });
    expect(await spentIn(l)).toBe(50);
  });

  it("refuses an unknown category, a missing row and a split purchase", async () => {
    const { l, waiting } = await withPast("Example Mart", ["Groceries"]);
    const id = await waiting();
    await expect(
      l.store.edits.setCategory({ id, category: "Grocreies" }),
    ).rejects.toThrow("no category called Grocreies");
    await expect(
      l.store.edits.setCategory({ id: "nope", category: "Groceries" }),
    ).rejects.toThrow("not found");
    await l.store.edits.saveSplits({
      id,
      splits: [
        {
          id: "1",
          item: "Food",
          sku: "",
          category: "Groceries",
          amount: 12,
        },
      ],
    });
    await expect(
      l.store.edits.setCategory({ id, category: "Groceries" }),
    ).rejects.toThrow("change the items");
    expect(await l.store.transactions.get(id)).toMatchObject({
      status: "review",
    });
  });
});

describe("accepting what is usual", () => {
  it("offers a match only when every earlier choice agrees", async () => {
    for (const [past, expected] of [
      [["Groceries", "Groceries"], true],
      [["Groceries", "Groceries", "Groceries", "Pets"], undefined],
      [["Groceries"], undefined],
    ] as const) {
      const { l, waiting } = await withPast("Example Mart", past);
      await waiting();
      const [item] = await l.store.transactions.queue();
      expect(item?.suggestion?.isMatch).toBe(expected);
    }
  });

  it("lets a guess through without learning from it, but not a change of kind", async () => {
    const { l, waiting } = await withPast("Example Mart", [
      "Groceries",
      "Groceries",
    ]);
    const refund = await waiting({ amountCents: 1200n });
    const transfer = await waiting({ isTransfer: true });
    const guess = await waiting({
      merchant: "Somewhere New",
      category: "Pets",
      externalRefs: {
        grooming: {
          tier: 3,
          confidence: 0.6,
          reason: "The name suggests a pet shop.",
          suggestedCategory: null,
          fingerprint: null,
        },
      },
    });
    const items = await l.store.transactions.queue();
    const queue = new Map(items.map((item) => [item.transaction.id, item]));
    expect(queue.get(refund)?.suggestion).toBeNull();
    expect(queue.get(transfer)?.suggestion?.isMatch).toBe(false);
    expect(queue.get(guess)?.suggestion).toEqual({
      category: "Pets",
      reason: "The name suggests a pet shop.",
      isMatch: false,
      keepsKind: true,
    });
    expect(items.filter((item) => item.isUsual)).toHaveLength(1);
    const accepted = await l.store.edits.acceptUsual([refund, transfer, guess]);
    expect(accepted.ids).toEqual([guess]);
    const again = await l.store.edits.acceptUsual([refund, transfer]);
    expect(again).toEqual({ ids: [], undoId: null });

    for (const day of ["11", "12"]) {
      const next = await waiting({
        merchant: "Somewhere New",
        category: "Pets",
        date: `2030-04-${day}`,
      });
      await l.store.edits.acceptUsual([next]);
    }
    const later = await waiting({ merchant: "Somewhere New" });
    const stillWaiting = await l.store.transactions.queue();
    const item = stillWaiting.find(
      ({ transaction }) => transaction.id === later,
    );
    expect(item?.suggestion).toBeNull();
  });

  it("asks about a guess that would change what the money counts as", async () => {
    const { l, waiting } = await withPast("Example Lender", ["Shopping"]);
    await l.category("Auto Payment");
    const guess = (suggestedCategory: string, flowOverride?: "debt_payment") =>
      waiting({
        category: "Shopping",
        merchant: "Example Lender",
        ...(flowOverride === undefined ? {} : { flowOverride }),
        externalRefs: {
          grooming: {
            tier: 3,
            confidence: 0.6,
            reason: "The name suggests a lender.",
            suggestedCategory,
            fingerprint: null,
          },
        },
      });
    const loan = await guess("Auto Payment");
    const decided = await guess("Groceries", "debt_payment");
    const queue = await l.store.transactions.queue();
    expect(queue.map((item) => item.suggestion?.keepsKind)).toEqual([
      false,
      false,
    ]);
    const accepted = await l.store.edits.acceptUsual([loan, decided]);
    expect(accepted.ids).toEqual([]);
  });

  it("accepts a group together and undoes it together", async () => {
    const { l, waiting } = await withPast("Example Mart", [
      "Groceries",
      "Groceries",
    ]);
    const ids = [
      await waiting(),
      await waiting({ category: "Pets", amountCents: -1300n }),
    ];
    const other = await waiting({ merchant: "Somewhere New" });
    const accepted = await l.store.edits.acceptUsual([...ids, other]);
    expect(accepted.ids.toSorted()).toEqual(ids.toSorted());
    expect(await l.store.transactions.waitingCount()).toBe(1);

    await l.store.edits.undo(undoIdOf(accepted));
    expect(await l.store.transactions.waitingCount()).toBe(3);
    const restored = await Promise.all(
      ids.map((id) => l.store.transactions.get(id)),
    );
    expect(restored.map((row) => row?.category)).toEqual([null, "Pets"]);
  });
});

describe("hiding a transaction", () => {
  it("takes it out of every total and puts it back on undo", async () => {
    const l = createTestLedger();
    const card = await l.account("Card", "credit_card", -5000n);
    const id = await l.tx({
      accountId: card,
      date: "2030-04-05",
      amountCents: -5000n,
      category: "Shopping",
      needsReview: true,
    });
    await l.store.edits.saveSplits({
      id,
      splits: [
        { id: "1", item: "Mug", sku: "", category: "Home", amount: 20 },
        { id: "2", item: "Lamp", sku: "", category: "Home", amount: 30 },
      ],
    });
    expect(await spentIn(l)).toBe(50);

    const hidden = await l.store.edits.setHidden({ id, hidden: true });
    expect(await spentIn(l)).toBe(0);
    expect(await l.store.transactions.waitingCount()).toBe(0);
    expect(await l.store.transactions.list({})).toMatchObject({ total: 0 });
    const shown = await l.store.transactions.list({ show: "hidden" });
    expect(shown.transactions.map((row) => row.id)).toEqual([id]);

    await l.store.edits.undo(undoIdOf(hidden));
    expect(await spentIn(l)).toBe(50);
    expect(await l.store.transactions.waitingCount()).toBe(1);

    await l.store.edits.setHidden({ id, hidden: true });
    await l.store.edits.setHidden({ id, hidden: false });
    expect(await spentIn(l)).toBe(50);
  });

  it("corrects a balance that is worked out from transactions", async () => {
    const l = createTestLedger();
    const connection = await l.prisma.syncConnection.create({
      data: {
        provider: "walletfeed",
        displayName: "WalletFeed",
        institutionName: null,
        externalId: "walletfeed",
      },
    });
    const card = await l.account("Wallet card", "credit_card", -9000n);
    await l.prisma.account.update({
      where: { id: card },
      data: { connectionId: connection.id },
    });
    await l.balance(card, "2030-04-01", -4000n, "manual");
    const id = await l.tx({
      accountId: card,
      date: "2030-04-05",
      amountCents: -5000n,
    });
    const hidden = await l.store.edits.setHidden({ id, hidden: true });
    expect(l.state.accounts.get(card)?.balanceCents).toBe(-4000n);
    await l.store.edits.undo(undoIdOf(hidden));
    expect(l.state.accounts.get(card)?.balanceCents).toBe(-9000n);
  });
});

describe("undo", () => {
  it("restores the category, the reviewer and what the money counted as", async () => {
    const l = createTestLedger();
    const bank = await l.account("Bank", "checking", 0n);
    await l.category("Groceries");
    const id = await l.tx({
      accountId: bank,
      date: "2030-04-05",
      amountCents: -5000n,
      category: "Rent",
      flowOverride: "investment",
      reviewed: true,
    });
    const before = l.state.transactions.get(id);
    const edit = await l.store.edits.setCategory({ id, category: "Groceries" });
    await l.store.edits.undo(undoIdOf(edit));
    const after = l.state.transactions.get(id);
    expect({ ...after, updatedAt: null }).toEqual({
      ...before,
      updatedAt: null,
    });
    await expect(l.store.edits.undo(undoIdOf(edit))).rejects.toThrow(
      "no longer be undone",
    );
  });

  it("is lost in a restart, but every change can still be made again", async () => {
    const l = createTestLedger();
    const bank = await l.account("Bank", "checking", 0n);
    await l.category("Groceries");
    const id = await l.tx({
      accountId: bank,
      date: "2030-04-05",
      amountCents: -5000n,
      category: "Rent",
    });
    const filed = await l.store.edits.setCategory({
      id,
      category: "Groceries",
    });
    const hidden = await l.store.edits.setHidden({ id, hidden: true });

    const restarted = new PrismaFinanceStore(l.prisma, {
      clock: () => LEDGER_NOW,
    });
    for (const edit of [hidden, filed]) {
      await expect(restarted.edits.undo(undoIdOf(edit))).rejects.toThrow(
        "Open the transaction to change it",
      );
    }
    await restarted.edits.setHidden({ id, hidden: false });
    await restarted.edits.setCategory({ id, category: "Rent" });
    expect(await restarted.transactions.get(id)).toMatchObject({
      category: "Rent",
      hidden: false,
    });
    expect(await restarted.months.get("2030-04")).toMatchObject({
      spending: 50,
    });
  });

  it("does not let an older undo erase a newer change", async () => {
    const { l, waiting } = await withPast("Example Mart", ["Groceries"]);
    const id = await waiting();
    const first = await l.store.edits.setCategory({
      id,
      category: "Groceries",
    });
    const second = await l.store.edits.setFlagged({ id, flagged: true });
    await expect(l.store.edits.undo(undoIdOf(first))).rejects.toThrow(
      "newer change",
    );
    await l.store.edits.undo(undoIdOf(second));
    await l.store.edits.undo(undoIdOf(first));
    expect(await l.store.transactions.get(id)).toMatchObject({
      category: null,
    });
  });
});

describe("a transaction that looks wrong", () => {
  it("waits, out of every group and every rule, until a person settles it", async () => {
    const { l, waiting } = await withPast("Example Mart", [
      "Groceries",
      "Groceries",
    ]);
    const id = await waiting();
    await l.store.edits.setFlagged({ id, flagged: true });
    const [item] = await l.store.transactions.queue();
    expect(item).toMatchObject({
      isUsual: false,
      transaction: { flagged: true },
    });
    expect(await l.store.edits.acceptUsual([id])).toEqual({
      ids: [],
      undoId: null,
    });
    const { transactions } = await l.store.grooming.readInput();
    expect(transactions).toEqual([]);

    await l.store.edits.setCategory({ id, category: "Groceries" });
    expect(await l.store.transactions.get(id)).toMatchObject({
      flagged: false,
      status: "approved",
    });
  });

  it("brings back a filed one, and undo files it again", async () => {
    const { l, waiting } = await withPast("Example Mart", ["Groceries"]);
    const id = await waiting({ needsReview: false, category: "Groceries" });
    const flag = await l.store.edits.setFlagged({ id, flagged: true });
    expect(await l.store.transactions.waitingCount()).toBe(1);
    await l.store.edits.setFlagged({ id, flagged: false });
    expect(await l.store.transactions.get(id)).toMatchObject({
      flagged: false,
      status: "review",
    });
    const second = await l.store.edits.setFlagged({ id, flagged: true });
    await l.store.edits.undo(undoIdOf(second));
    expect(undoIdOf(flag)).not.toBe("");
    expect(await l.store.transactions.get(id)).toMatchObject({
      flagged: false,
    });
  });
});

describe("listing transactions", () => {
  it("filters by month, account, category, text and state, page by page", async () => {
    const l = createTestLedger();
    const bank = await l.account("Bank", "checking", 0n);
    const card = await l.account("Card", "credit_card", 0n);
    for (let day = 1; day <= 9; day += 1) {
      await l.tx({
        accountId: day % 2 === 0 ? bank : card,
        date: `2030-0${day > 5 ? "4" : "3"}-0${String(day)}`,
        amountCents: -1000n,
        merchant: day === 1 ? "Target Special" : `Shop ${String(day)}`,
        needsReview: day < 4,
        ...(day === 2 ? { notes: "for the garden" } : {}),
        ...(day < 7 ? { category: "Groceries" } : {}),
      });
    }
    const { list } = l.store.transactions;
    const page = await list({ limit: 4 });
    expect(page.transactions).toHaveLength(4);
    expect(page.total).toBe(9);
    const rest = await list({ limit: 4, offset: 8 });
    expect(rest.transactions.map((row) => row.merchant)).toEqual([
      "Target Special",
    ]);
    expect(await list({ month: "2030-04" })).toMatchObject({ total: 4 });
    expect(await list({ accountId: bank })).toMatchObject({ total: 4 });
    expect(await list({ category: "Uncategorized" })).toMatchObject({
      total: 3,
    });
    expect(await list({ search: "target" })).toMatchObject({ total: 1 });
    expect(await list({ search: "garden" })).toMatchObject({ total: 1 });
    expect(await list({ show: "review", month: "2030-03" })).toMatchObject({
      total: 3,
    });
  });
});
