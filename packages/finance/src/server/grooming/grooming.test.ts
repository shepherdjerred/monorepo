import type { LlmCategorizerRun } from "@shepherdjerred/finance/enrichment/llm/categorizer.ts";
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

function fakeModel(answer: Answer) {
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
    }),
  };
  return { asked, run };
}

async function setup() {
  const fake = createFakeFinancePrisma();
  const store = new PrismaFinanceStore(fake.prisma, { clock: () => NOW });
  const account = await fake.prisma.account.create({
    data: { name: "Card", type: "credit_card", isAsset: false },
  });
  const group = await fake.prisma.categoryGroup.upsert({
    where: { name: "All" },
    update: {},
    create: { name: "All", type: "expense" },
  });
  const ids = new Map<string, string>();
  for (const name of ["Shopping", "Software", "Groceries", "Transfer"]) {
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
    } = {},
  ) => {
    count += 1;
    const row = await fake.prisma.transaction.create({
      data: {
        accountId: options.accountId ?? account.id,
        categoryId: ids.get(options.category ?? "") ?? null,
        date: new Date("2030-04-10T00:00:00.000Z"),
        amountCents: -1000n - BigInt(count),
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
  return { fake, store, add, read, ids };
}

const says = (
  category: string,
  confidence: number,
  reasoning = "Because.",
): Answer => {
  const output = { category, confidence, reasoning };
  return () => output;
};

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
    const { store, add, read } = await setup();
    const id = await add("Mystery Shop");
    const model = fakeModel(() => null);
    await runGroomingBatch(store.grooming, model.run);
    expect(read(id).grooming).toBeUndefined();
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
