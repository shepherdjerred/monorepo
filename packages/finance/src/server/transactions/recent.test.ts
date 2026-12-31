import { AUTO_REVIEWER } from "@shepherdjerred/finance/server/grooming/apply.ts";
import {
  createTestLedger,
  LEDGER_NOW,
} from "@shepherdjerred/finance/server/testing/ledger.ts";
import { describe, expect, it } from "vitest";

async function withHistory() {
  const l = createTestLedger();
  const card = await l.account("Card", "credit_card", 0n);
  const tx = async (
    date: string,
    amountCents: bigint,
    merchant: string,
    filedBy: string | null,
  ) => {
    const id = await l.tx({
      accountId: card,
      date,
      amountCents,
      merchant,
      category: "Groceries",
      needsReview: filedBy === null,
    });
    const row = l.state.transactions.get(id);
    if (row === undefined) throw new Error("Expected the row");
    // The day it arrived, which the in-memory database takes from the clock.
    const createdAt = new Date(`${date}T18:00:00.000Z`);
    l.state.transactions.set(id, {
      ...row,
      createdAt,
      reviewedAt: filedBy === null ? null : createdAt,
      reviewedBy: filedBy,
    });
    return id;
  };
  for (const day of ["01", "08", "15", "22"]) {
    await tx(`2029-12-${day}`, -3000n, "Example Mart", "workbench");
  }
  return { l, tx };
}

describe("what is new", () => {
  it("shows what Finance filed by itself, the unusual first, until seen", async () => {
    const { l, tx } = await withHistory();
    const usual = await tx("2030-04-18", -3100n, "Example Mart", AUTO_REVIEWER);
    const large = await tx("2030-04-16", -9900n, "Example Mart", AUTO_REVIEWER);
    const waiting = await tx("2030-04-17", -500n, "Example Kiosk", null);
    await tx("2030-04-17", -3000n, "Example Mart", "workbench");
    await tx("2030-01-05", -3000n, "Example Mart", AUTO_REVIEWER);

    const recent = await l.store.recent.get();
    expect(recent).toMatchObject({
      since: null,
      until: LEDGER_NOW.toISOString(),
    });
    expect(
      recent.items.map((item) => [item.transaction.id, item.surprises]),
    ).toEqual([
      [large, [{ kind: "larger", usual: 30 }]],
      [waiting, [{ kind: "first_time" }]],
      [usual, []],
    ]);

    await l.store.recent.markSeen({
      until: "2030-04-17T20:00:00.000Z",
      latestIds: [],
    });
    const after = await l.store.recent.get();
    expect(after.items.map((item) => item.transaction.id)).toEqual([usual]);
    expect(after.since).toBe("2030-04-17T20:00:00.000Z");
  });

  it("still shows a row whose sync was saved after the page was read", async () => {
    const { l, tx } = await withHistory();
    const arrive = async (id: string, createdAt: string) => {
      const row = l.state.transactions.get(id);
      if (row === undefined) throw new Error("Expected the row");
      l.state.transactions.set(id, { ...row, createdAt: new Date(createdAt) });
      const { items } = await l.store.recent.get();
      return items.map((item) => item.transaction.id);
    };
    const seen = await tx("2030-04-18", -3100n, "Example Mart", AUTO_REVIEWER);
    expect(await arrive(seen, "2030-04-20T19:59:30.000Z")).toEqual([seen]);
    await l.store.recent.markSeen(await l.store.recent.get());

    const late = await tx("2030-04-18", -3200n, "Example Mart", AUTO_REVIEWER);
    expect(await arrive(late, "2030-04-20T19:59:00.000Z")).toEqual([late]);
  });

  it("never goes back, and never past now", async () => {
    const { l } = await withHistory();
    await l.store.recent.markSeen({
      until: "2031-01-01T00:00:00.000Z",
      latestIds: [],
    });
    await l.store.recent.markSeen({
      until: "2030-01-01T00:00:00.000Z",
      latestIds: [],
    });
    const { since } = await l.store.recent.get();
    expect(since).toBe(LEDGER_NOW.toISOString());
  });
});

it("asks about the surprising ones first", async () => {
  const { l, tx } = await withHistory();
  const usual = await tx("2030-04-18", -3100n, "Example Mart", null);
  const first = await tx("2030-04-10", -4000n, "Example Kiosk", null);
  const repeat = await tx("2030-04-11", -4000n, "Example Kiosk", null);
  const queue = await l.store.transactions.queue();
  expect(
    queue.map((item) => [
      item.transaction.id,
      item.surprises.map(({ kind }) => kind),
      item.isUsual,
    ]),
  ).toEqual([
    [repeat, ["duplicate"], false],
    [first, ["first_time"], false],
    [usual, [], true],
  ]);
  expect(await l.store.transactions.get(repeat)).toMatchObject({
    surprises: [{ kind: "duplicate", otherId: first, otherDate: "2030-04-10" }],
  });
  const accepted = await l.store.edits.acceptUsual([usual, first, repeat]);
  expect(accepted.ids).toEqual([usual]);
});
