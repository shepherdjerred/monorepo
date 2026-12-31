import type { GroomedProposal } from "@shepherdjerred/finance/server/grooming/types.ts";
import type { FinancePrismaClient } from "@shepherdjerred/finance/server/prisma-store-types.ts";
import { sourceIdsOf } from "@shepherdjerred/finance/server/ledger/source-refs.ts";
import { PrismaFinanceStore } from "@shepherdjerred/finance/server/prisma-store.ts";
import {
  createTestLedger,
  LEDGER_NOW,
} from "@shepherdjerred/finance/server/testing/ledger.ts";
import { describe, expect, it } from "vitest";

async function setup() {
  const l = createTestLedger();
  const card = await l.account("Card", "credit_card", 0n);
  await l.category("Pets");
  const waiting = (amountCents = -5000n) =>
    l.tx({
      accountId: card,
      date: "2030-04-05",
      amountCents,
      category: "Groceries",
      needsReview: true,
    });
  const read = (id: string) => l.store.transactions.get(id);

  /** The same ledger, where something else is saved just before each write. */
  function interrupted(first: () => Promise<unknown>) {
    const prisma: FinancePrismaClient = {
      ...l.prisma,
      $transaction: async (fn, options) => {
        await first();
        return l.prisma.$transaction(fn, options);
      },
    };
    return new PrismaFinanceStore(prisma, { clock: () => LEDGER_NOW });
  }
  return { l, waiting, read, interrupted };
}

function proposal(
  transactionId: string,
  splits?: GroomedProposal["splits"],
): GroomedProposal {
  return {
    transactionId,
    vendor: "costco",
    sourceTruth: true,
    confidence: 0.95,
    status: "auto_approved",
    note: "",
    reason: "On the receipt.",
    emailRefIds: [],
    ...(splits === undefined ? {} : { splits }),
  };
}

const RECEIPT = [
  { label: "Apples", category: "Groceries", amountCents: 2000n },
  { label: "Bread", category: "Groceries", amountCents: 3000n },
];
const ONE_ITEM = {
  id: "1",
  item: "Cat food",
  sku: "",
  category: "Pets",
  amount: 50,
};

describe("a decision made while another is being saved", () => {
  it("is not accepted over", async () => {
    const { l, waiting, read, interrupted } = await setup();
    const flagged = await waiting(-4000n);
    const filed = await waiting(-4500n);
    const usual = await waiting();
    const store = interrupted(async () => {
      await l.store.edits.setFlagged({ id: flagged, flagged: true });
      await l.store.edits.setCategory({ id: filed, category: "Pets" });
    });

    const accepted = await store.edits.acceptUsual([flagged, filed, usual]);

    expect(accepted.ids).toEqual([usual]);
    expect(await read(flagged)).toMatchObject({
      flagged: true,
      status: "review",
    });
    expect(await read(filed)).toMatchObject({ category: "Pets" });
  });

  it("leaves nothing to approve", async () => {
    const { l, waiting, interrupted } = await setup();
    const id = await waiting();
    const store = interrupted(() =>
      l.store.edits.setCategory({ id, category: "Pets" }),
    );
    expect(await store.edits.approve(id)).toEqual({ ids: [], undoId: null });
  });

  it("is what an undo goes back to", async () => {
    const { l, waiting, read, interrupted } = await setup();
    const id = await waiting();
    let isFirst = true;
    const store = interrupted(async () => {
      if (!isFirst) return;
      isFirst = false;
      await l.store.edits.setCategory({ id, category: "Pets" });
    });
    const { undoId } = await store.edits.setHidden({ id, hidden: true });
    await store.edits.undo(undoId ?? "");
    expect(await read(id)).toMatchObject({ category: "Pets", hidden: false });
  });
});

describe("grooming that answers late", () => {
  type Ledger = Awaited<ReturnType<typeof setup>>["l"];
  it.each<[string, (l: Ledger, id: string) => Promise<unknown>]>([
    ["hid", (l, id) => l.store.edits.setHidden({ id, hidden: true })],
    ["flagged", (l, id) => l.store.edits.setFlagged({ id, flagged: true })],
    ["split", (l, id) => l.store.edits.saveSplits({ id, splits: [ONE_ITEM] })],
    ["approved", (l, id) => l.store.edits.approve(id)],
    ["filed", (l, id) => l.store.edits.setCategory({ id, category: "Pets" })],
    [
      "filed and undid",
      async (l, id) => {
        const { undoId } = await l.store.edits.approve(id);
        await l.store.edits.undo(undoId ?? "");
      },
    ],
  ])("leaves a purchase a person %s in the meantime", async (_, decide) => {
    const { l, waiting, read } = await setup();
    const id = await waiting();
    const { versions } = await l.store.grooming.readInput();
    await decide(l, id);
    const before = await read(id);
    const month = await l.store.months.get("2030-04");

    expect(
      await l.store.grooming.apply([proposal(id, RECEIPT)], versions),
    ).toEqual({ appliedCount: 0 });
    expect(await read(id)).toEqual(before);
    expect(await l.store.months.get("2030-04")).toEqual(month);
  });

  it("files one nobody touched", async () => {
    const { l, waiting, read } = await setup();
    const id = await waiting();
    const { versions } = await l.store.grooming.readInput();
    await l.store.grooming.apply([proposal(id, RECEIPT)], versions);
    expect(await read(id)).toMatchObject({
      filedBy: "finance",
      splits: [{ item: "Apples" }, { item: "Bread" }],
    });
  });
});

it("keeps new items of a hidden purchase hidden", async () => {
  const { l, waiting } = await setup();
  const id = await waiting();
  await l.store.edits.setHidden({ id, hidden: true });
  await l.store.edits.saveSplits({ id, splits: [ONE_ITEM] });
  expect(await l.store.months.get("2030-04")).toMatchObject({ spending: 0 });
});

it("undoes only what nothing else has changed since", async () => {
  const { l, waiting, read } = await setup();
  const synced = await waiting();
  const untouched = await waiting(-4000n);
  const { undoId } = await l.store.edits.acceptUsual([synced, untouched]);
  if (undoId === null) throw new Error("Expected something to undo");
  // A sync found that this one pays a card. It says so in no field a person has.
  await l.prisma.transaction.update({
    where: { id: synced },
    data: {
      isTransfer: true,
      categoryId: await l.category("Credit Card Payment"),
    },
  });

  expect(await l.store.edits.undo(undoId)).toEqual({
    ids: [untouched],
    undoId: null,
  });
  expect(await read(synced)).toMatchObject({
    category: "Credit Card Payment",
    countsAs: "transfer",
  });
  expect(await read(untouched)).toMatchObject({ status: "review" });
});

describe("a source's row", () => {
  /** Runs `onLock` whenever something waits for a lock. */
  function locking(l: ReturnType<typeof createTestLedger>, onLock: Locked) {
    const prisma: FinancePrismaClient = {
      ...l.prisma,
      $transaction: (work, options) =>
        l.prisma.$transaction(
          (tx) =>
            work({ ...tx, $queryRaw: (query) => onLock(query.join("?")) }),
          options,
        ),
    };
    return new PrismaFinanceStore(prisma, { clock: () => LEDGER_NOW });
  }
  type Locked = (query: string) => Promise<unknown>;
  const push = {
    id: "w1",
    merchant: "Example Shop",
    amount: -50,
    accountId: "Card",
    occurredAt: "2030-04-05",
  };

  it("keeps what was saved about a purchase while it waited", async () => {
    const { l, waiting } = await setup();
    const id = await waiting();
    const store = locking(l, async (query) => {
      if (query.includes('"transactions"')) {
        await l.prisma.transaction.update({
          where: { id },
          data: { externalRefs: { sources: { simplefin: "s1" } } },
        });
      }
    });
    expect(await store.ingestWalletFeed(push)).toMatchObject({
      transactionId: id,
    });
    const [row] = await l.prisma.transaction.findMany({
      where: { id: { in: [id] } },
    });
    expect(sourceIdsOf(row?.externalRefs)).toEqual({
      simplefin: "s1",
      walletfeed: "w1",
    });
  });

  it("is locked after its account, whoever changes it", async () => {
    const { l, waiting } = await setup();
    const id = await waiting();
    const locked: string[] = [];
    const store = locking(l, (query) => {
      locked.push(query.includes('"accounts"') ? "account" : "purchase");
      return Promise.resolve();
    });
    const changes: [string, () => Promise<unknown>][] = [
      ["push", () => store.ingestWalletFeed(push)],
      ["update", () => store.ingestWalletFeed({ ...push, isUpdate: true })],
      ["hide", () => store.edits.setHidden({ id, hidden: true })],
    ];
    for (const [name, change] of changes) {
      locked.length = 0;
      await change();
      const first = locked.indexOf("purchase");
      expect([name, first > 0, locked[0]]).toEqual([name, true, "account"]);
    }
  });
});
