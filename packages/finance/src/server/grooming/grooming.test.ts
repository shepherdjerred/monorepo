import type {
  LlmCategorizerRun,
  LlmCategorizerRunSummary,
} from "@shepherdjerred/finance/enrichment/llm/categorizer.ts";
import type {
  LlmCategorizerInput,
  LlmCategorizerOutput,
} from "@shepherdjerred/finance/enrichment/types.ts";
import { PrismaFinanceStore } from "@shepherdjerred/finance/server/prisma-store.ts";
import { createFakeFinancePrisma } from "@shepherdjerred/finance/server/testing/fake-prisma.ts";
import { describe, expect, it } from "vitest";
import { readGroomingRecord } from "./apply.ts";
import { runGroomingBatch } from "./run.ts";

const NOW = new Date("2030-04-15T12:00:00.000Z");

type Answer = (input: LlmCategorizerInput) => LlmCategorizerOutput | null;

function fakeModel(
  answer: Answer,
  summary: Partial<LlmCategorizerRunSummary> = {},
) {
  const asked: LlmCategorizerInput[] = [];
  const run: LlmCategorizerRun = {
    categorize: (input) => {
      asked.push(input);
      return Promise.resolve(answer(input));
    },
    summary: () => ({
      calls: asked.length,
      costUsd: 0,
      stopped: false,
      failures: [],
      notStarted: [],
      ...summary,
    }),
  };
  return { asked, run };
}

async function setup() {
  const fake = createFakeFinancePrisma();
  const time = { now: NOW };
  const store = new PrismaFinanceStore(fake.prisma, { clock: () => time.now });
  const account = await fake.prisma.account.create({
    data: { name: "Card", type: "credit_card", isAsset: false },
  });
  const group = await fake.prisma.categoryGroup.upsert({
    where: { name: "All" },
    update: {},
    create: { name: "All", type: "expense" },
  });
  const ids = new Map<string, string>();
  for (const name of [
    "Shopping",
    "Software",
    "Groceries",
    "Transfer",
    "Auto Payment",
  ]) {
    const category = await fake.prisma.category.upsert({
      where: { name },
      update: {},
      create: {
        name,
        groupId: group.id,
        type: name === "Transfer" ? "transfer" : "expense",
      },
    });
    ids.set(name, category.id);
  }
  let count = 0;
  const add = async (
    merchantName: string,
    options: {
      readonly category?: string;
      readonly reviewedBy?: string;
      readonly notes?: string;
      readonly accountId?: string;
      readonly cents?: bigint;
    } = {},
  ) => {
    count += 1;
    const row = await fake.prisma.transaction.create({
      data: {
        accountId: options.accountId ?? account.id,
        categoryId: ids.get(options.category ?? "") ?? null,
        date: new Date("2030-04-10T00:00:00.000Z"),
        amountCents: options.cents ?? -1000n - BigInt(count),
        merchantName,
        originalStatement: `${merchantName} #${String(count)}`,
        notes: options.notes ?? null,
        needsReview: options.reviewedBy === undefined,
        reviewedBy: options.reviewedBy ?? null,
        dedupHash: `row-${String(count)}`,
      },
    });
    return row.id;
  };
  const read = (id: string) => {
    const row = fake.state.transactions.get(id);
    if (row === undefined) throw new Error(`No row ${id}`);
    return { ...row, grooming: readGroomingRecord(row.externalRefs) };
  };
  return { fake, store, add, read, ids, time };
}

const says = (
  category: string,
  confidence: number,
  reasoning = "Because.",
): Answer => {
  const output = { category, confidence, reasoning };
  return () => output;
};

const LOAN_STATEMENT = [
  "Payment Date: 04/10/2030",
  "Total Payment: $100.00",
  "Applied to Principal: $80.00",
  "Applied to Interest: $20.00",
].join("\n");

const RECEIPT = {
  id: "receipt",
  subject: "Your receipt",
  fromAddress: "receipts@costco.com",
  receivedAt: "2030-04-10T12:00:00.000Z",
  excerptText:
    "04/10/2030\n123456 EXAMPLE APPLES $20.00\n654321 EXAMPLE TOWELS $80.00\nTotal: $100.00",
};

describe("rules", () => {
  it("file into the kept spelling of a category that exists twice", async () => {
    const { store, add, read, fake, ids } = await setup();
    const group = await fake.prisma.categoryGroup.upsert({
      where: { name: "All" },
      update: {},
      create: { name: "All", type: "expense" },
    });
    const twin = await fake.prisma.category.upsert({
      where: { name: "shopping" },
      update: {},
      create: { name: "shopping", groupId: group.id, type: "expense" },
    });
    for (const [id, pattern] of [
      [twin.id, "Example Lower"],
      [ids.get("Shopping"), "Example Upper"],
    ] as const) {
      fake.seedRule({
        id: `rule-${pattern}`,
        name: pattern,
        priority: 10,
        isEnabled: true,
        matchField: "merchant",
        matchOperator: "contains",
        matchPattern: pattern,
        minAmountCents: null,
        maxAmountCents: null,
        targetCategoryId: id ?? null,
        targetMerchantName: null,
        addTags: [],
        setNeedsReview: false,
        source: "user",
        createdAt: NOW,
        updatedAt: NOW,
      });
    }
    const rows = [await add("Example Lower"), await add("Example Upper")];
    await runGroomingBatch(store.grooming, undefined);
    const [lower, upper] = rows.map((id) => read(id));
    expect(lower?.needsReview).toBe(false);
    expect(lower?.categoryId).not.toBeNull();
    expect(lower?.categoryId).toBe(upper?.categoryId);
  });
});

describe("what grooming may change", () => {
  it("counts a guess for nothing until a person files it", async () => {
    const { store, add, read, fake } = await setup();
    const id = await add("Example Kiosk");
    const month = await store.months.get("2030-04");
    const model = fakeModel(() => ({
      category: "Transfer",
      merchant: "Example Inc Class A",
      confidence: 0.3,
      reasoning: "Perhaps a transfer.",
    }));
    await runGroomingBatch(store.grooming, model.run);

    expect(await store.months.get("2030-04")).toEqual(month);
    expect(month?.spending).toBe(10.01);
    expect(read(id)).toMatchObject({
      categoryId: null,
      merchantName: "Example Kiosk",
      needsReview: true,
      grooming: { suggestedCategory: "Transfer", confidence: 0.3 },
    });
    expect(fake.state.audits.at(-1)).toMatchObject({
      before: { category: null, merchantName: "Example Kiosk" },
      after: {
        category: null,
        merchantName: "Example Kiosk",
        suggestedCategory: "Transfer",
      },
    });
    const [item] = await store.transactions.queue();
    expect(item).toMatchObject({
      isUsual: false,
      suggestion: { category: "Transfer", keepsKind: false },
    });
    expect(await store.edits.acceptUsual([id])).toMatchObject({ ids: [] });

    // What people decide for this shop later is not held to the old guess.
    for (let i = 0; i < 2; i += 1) {
      await add("Example Kiosk", {
        category: "Groceries",
        reviewedBy: "Example Person",
      });
    }
    await runGroomingBatch(store.grooming, model.run);
    expect(model.asked).toHaveLength(1);
    expect(read(id)).toMatchObject({ needsReview: false });
    expect(await store.transactions.get(id)).toMatchObject({
      category: "Groceries",
      countsAs: "spending",
    });
  });

  it("keeps a receipt's items out until the purchase is filed", async () => {
    const { store, add, fake } = await setup();
    const id = await add("Costco", { category: "Shopping", cents: -10_000n });
    await store.grooming.saveEmails([RECEIPT]);
    const month = await store.months.get("2030-04");
    const model = fakeModel(({ receiptItems }) => ({
      category: "Groceries",
      confidence: receiptItems === undefined ? 0.95 : 0.6,
      reasoning: "Food.",
    }));
    await runGroomingBatch(store.grooming, model.run);
    expect(await store.months.get("2030-04")).toEqual(month);

    // Asked again, it still knows the receipt.
    await store.saveHints("Something new.");
    await runGroomingBatch(store.grooming, model.run);
    expect(model.asked.at(-1)?.receiptItems).toHaveLength(2);
    expect(await store.transactions.get(id)).toMatchObject({
      status: "review",
      category: "Shopping",
    });
    expect(fake.state.transactions.size).toBe(1);
  });

  it("uses a receipt for one purchase only", async () => {
    const { store, add } = await setup();
    const first = await add("Costco", {
      category: "Groceries",
      cents: -10_000n,
    });
    await store.grooming.saveEmails([RECEIPT]);
    const model = fakeModel(says("Groceries", 0.95));
    await runGroomingBatch(store.grooming, model.run);
    expect(await store.transactions.get(first)).toMatchObject({
      filedBy: "finance",
      splits: [{ amount: 20 }, { amount: 80 }],
    });

    const second = await add("Costco", {
      category: "Groceries",
      cents: -10_050n,
    });
    await runGroomingBatch(store.grooming, model.run);
    expect(model.asked.at(-1)?.receiptItems).toBeUndefined();
    const row = await store.transactions.get(second);
    expect(row).toMatchObject({ filedBy: "finance", category: "Groceries" });
    expect(row?.note ?? "").toBe("");
    expect(row?.splits ?? []).toEqual([]);
  });

  it.each([
    "receipts@costco.com.evil.test",
    "receipts@notcostco.com",
    '"receipts@costco.com" <someone@evil.test>',
  ])("files nothing on the word of %s", async (fromAddress) => {
    const { store, add } = await setup();
    const id = await add("Costco", {
      category: "Groceries",
      cents: -10_000n,
    });
    await store.grooming.saveEmails([{ ...RECEIPT, fromAddress }]);
    await runGroomingBatch(store.grooming, undefined);
    const row = await store.transactions.get(id);
    expect(row).toMatchObject({ status: "review" });
    expect(row?.splits ?? []).toEqual([]);
    expect(row?.note ?? "").toBe("");
  });

  it("splits a loan payment into debt and interest", async () => {
    const { store, add } = await setup();
    const id = await add("Edfinancial", {
      category: "Auto Payment",
      cents: -10_000n,
    });
    await store.grooming.saveEmails([
      {
        id: "loan",
        subject: "Payment received",
        fromAddress: "no-reply@edfinancial.com",
        receivedAt: "2030-04-10T12:00:00.000Z",
        excerptText: LOAN_STATEMENT,
      },
    ]);
    await runGroomingBatch(store.grooming, undefined);
    expect(await store.transactions.get(id)).toMatchObject({
      filedBy: "finance",
      splits: [
        { category: "Loan Repayment", amount: 80 },
        { category: "Loan Interest", amount: 20 },
      ],
    });
    expect(await store.months.get("2030-04")).toMatchObject({
      debtPaid: 80,
      spending: 20,
    });
  });

  it("asks before a statement turns a transfer into spending", async () => {
    const { store, add } = await setup();
    const id = await add("Edfinancial", {
      category: "Transfer",
      cents: -10_000n,
    });
    await store.grooming.saveEmails([
      {
        id: "loan",
        subject: "Payment received",
        fromAddress: "no-reply@edfinancial.com",
        receivedAt: "2030-04-10T12:00:00.000Z",
        excerptText: LOAN_STATEMENT,
      },
    ]);
    await runGroomingBatch(store.grooming, undefined);
    const row = await store.transactions.get(id);
    expect(row).toMatchObject({ status: "review", countsAs: "transfer" });
    expect(row?.splits ?? []).toEqual([]);
    expect(row?.reason).toContain("from transfer to debt payment");
  });
});

describe("grooming", () => {
  it("files what it is sure of and keeps the rest with a reason", async () => {
    const { store, add, read, ids } = await setup();
    const sure = await add("Example Store");
    const unsure = await add("Mystery Shop", { category: "Shopping" });
    const { run } = fakeModel(({ transaction }) => ({
      category: "Software",
      confidence: transaction.merchant === "Example Store" ? 0.95 : 0.6,
      reasoning: "Sells apps.",
    }));

    const result = await runGroomingBatch(store.grooming, run);

    expect(result).toMatchObject({ autoApproved: 1, awaitingReview: 1 });
    expect(read(sure)).toMatchObject({
      needsReview: false,
      reviewedBy: "enrichment:auto",
      categoryId: ids.get("Software"),
    });
    expect(read(unsure)).toMatchObject({
      needsReview: true,
      grooming: { confidence: 0.6, reason: "Sells apps." },
    });
  });

  it("suggests, but never makes, a change between spending and transfers", async () => {
    const { store, add, read, ids } = await setup();
    const payment = await add("Card Payment", { category: "Software" });
    await runGroomingBatch(
      store.grooming,
      fakeModel(says("Transfer", 0.99, "A card payment.")).run,
    );
    const row = read(payment);
    expect(row).toMatchObject({
      needsReview: true,
      categoryId: ids.get("Software"),
      grooming: { suggestedCategory: "Transfer" },
    });
    expect(row.grooming?.reason).toContain("from expense to transfer");
  });

  it("does not ask again until something it was told changes", async () => {
    const { store, add } = await setup();
    await add("Mystery Shop");
    const model = fakeModel(says("Shopping", 0.5));
    await runGroomingBatch(store.grooming, model.run);
    await runGroomingBatch(store.grooming, model.run);
    expect(model.asked).toHaveLength(1);

    await store.saveHints("Mystery Shop sells software.");
    await runGroomingBatch(store.grooming, model.run);
    expect(model.asked).toHaveLength(2);
    expect(model.asked[1]?.hintsText).toBe("Mystery Shop sells software.");
  });

  it("works through a long queue in batches", async () => {
    const { store, add } = await setup();
    for (let i = 0; i < 30; i += 1) await add(`Shop ${String(i)}`);
    const model = fakeModel(says("Shopping", 0.95));
    const first = await runGroomingBatch(store.grooming, model.run);
    expect(first).toMatchObject({ autoApproved: 25, remaining: 5 });
    const second = await runGroomingBatch(store.grooming, model.run);
    expect(second).toMatchObject({ autoApproved: 5, remaining: 0 });
  });

  it("leaves a row alone when the model has no answer, and retries it", async () => {
    const { store, add, read, time } = await setup();
    const id = await add("Mystery Shop");
    const model = fakeModel(() => null);
    await runGroomingBatch(store.grooming, model.run);
    expect(read(id).grooming).toBeUndefined();

    // Not in the same run, but the next day's.
    const again = await runGroomingBatch(store.grooming, model.run);
    expect(again.remaining).toBe(0);
    expect(model.asked).toHaveLength(1);
    time.now = new Date(NOW.getTime() + 86_400_000);
    await runGroomingBatch(store.grooming, model.run);
    expect(model.asked).toHaveLength(2);
  });

  it("learns from a person's decisions but not from its own", async () => {
    const { store, add, read, ids } = await setup();
    for (let i = 0; i < 2; i += 1) {
      await add("Corner Market", {
        category: "Groceries",
        reviewedBy: "Example Person",
      });
      await add("Robot Market", {
        category: "Groceries",
        reviewedBy: "enrichment:auto",
      });
    }
    const known = await add("Corner Market");
    await add("Robot Market");
    const model = fakeModel(says("Shopping", 0.5));
    await runGroomingBatch(store.grooming, model.run);
    expect(read(known)).toMatchObject({
      needsReview: false,
      categoryId: ids.get("Groceries"),
    });
    expect(model.asked.map(({ transaction }) => transaction.merchant)).toEqual([
      "Robot Market",
    ]);
  });

  it("keeps a person's note and decision", async () => {
    const { store, add, read, fake } = await setup();
    const noted = await add("Example Store", { notes: "Gift for a friend" });
    const reviewed = await add("Other Store", { category: "Shopping" });
    const model = fakeModel(({ transaction }) => {
      // Somebody approves the row while the model is answering.
      const row = fake.state.transactions.get(reviewed);
      if (row !== undefined && transaction.id === reviewed) {
        fake.state.transactions.set(reviewed, {
          ...row,
          needsReview: false,
          reviewedBy: "Example Person",
        });
      }
      return { category: "Software", confidence: 0.95, reasoning: "Apps." };
    });
    await runGroomingBatch(store.grooming, model.run);
    expect(read(noted).notes).toBe("Gift for a friend");
    expect(read(reviewed).reviewedBy).toBe("Example Person");
  });

  it("skips accounts that are not counted", async () => {
    const { store, add, fake } = await setup();
    const other = await fake.prisma.account.create({
      data: {
        name: "Someone else's",
        type: "checking",
        isAsset: true,
        status: "excluded",
      },
    });
    await add("Example Store", { accountId: other.id });
    const result = await runGroomingBatch(store.grooming, undefined);
    expect(result.transactionsProcessed).toBe(0);
  });
});

const asksFor = (asked: readonly LlmCategorizerInput[]) =>
  asked.map(({ transaction }) => transaction.merchant);

describe("a queue the model cannot clear", () => {
  it("reaches the other rows when a full batch fails", async () => {
    const { store, add, time } = await setup();
    for (let i = 0; i < 26; i += 1) await add(`Bad ${String(i)}`);
    await add("Example Store");
    const model = fakeModel(({ transaction }) =>
      transaction.merchant === "Example Store"
        ? { category: "Shopping", confidence: 0.95, reasoning: "A shop." }
        : null,
    );
    const first = await runGroomingBatch(store.grooming, model.run);
    expect(first).toMatchObject({ autoApproved: 0, remaining: 2 });
    const second = await runGroomingBatch(store.grooming, model.run);
    expect(second).toMatchObject({ autoApproved: 1, remaining: 0 });
    expect(new Set(asksFor(model.asked)).size).toBe(27);
    expect(model.asked).toHaveLength(27);

    // The next day a new row still goes before the ones that failed.
    time.now = new Date(NOW.getTime() + 86_400_000);
    await add("Zebra Store");
    await runGroomingBatch(store.grooming, model.run);
    expect(asksFor(model.asked)[27]).toBe("Zebra Store");
  });

  it("asks again soon about rows that were never tried", async () => {
    const { store, add } = await setup();
    const [late, stopped] = [await add("Late"), await add("Stopped")];
    const model = fakeModel(() => null, {
      notStarted: [late],
      failures: [
        {
          transactionId: stopped,
          kind: "budget_exceeded",
          message: "Not attempted",
          isOwn: false,
        },
      ],
    });
    const result = await runGroomingBatch(store.grooming, model.run);
    expect(result.remaining).toBe(1);
    await runGroomingBatch(store.grooming, model.run);
    expect(model.asked).toHaveLength(4);
  });

  it("does nothing while another groomer runs", async () => {
    const { fake, add } = await setup();
    await add("Example Store");
    const locks: string[] = [];
    const store = new PrismaFinanceStore(
      {
        ...fake.prisma,
        $transaction: (work) =>
          fake.prisma.$transaction((tx) =>
            work({
              ...tx,
              $queryRaw: (query) => {
                locks.push(query.join(""));
                return Promise.resolve([{ locked: false }]);
              },
            }),
          ),
      },
      { clock: () => NOW },
    );
    const model = fakeModel(says("Shopping", 0.95));
    expect(await runGroomingBatch(store.grooming, model.run)).toMatchObject({
      alreadyRunning: true,
      autoApproved: 0,
      remaining: 0,
    });
    expect(model.asked).toEqual([]);
    expect(locks).toHaveLength(1);
    expect(locks[0]).toContain("pg_try_advisory_xact_lock");
  });
});
