import { describe, expect, test } from "vitest";
import { findExistingRows, pairCardPayments } from "./matching.ts";
import type { LedgerRow, PaymentCandidate } from "./matching.ts";

describe("matching", () => {
  const bank: PaymentCandidate = {
    id: "bank-1",
    accountId: "checking",
    date: "2030-01-28",
    amountCents: -5000n,
    accountKind: "bank",
    mayBePayment: false,
  };
  const card: PaymentCandidate = {
    ...bank,
    id: "card-1",
    accountId: "card",
    date: "2030-01-24",
    amountCents: 5000n,
    accountKind: "card",
    mayBePayment: true,
  };

  test("pairs a card payment filed as spending, one to one", () => {
    expect(pairCardPayments([bank, { ...bank, id: "bank-2" }, card])).toEqual([
      { bankId: "bank-1", cardId: "card-1" },
    ]);
  });

  test("leaves refunds and distant payments alone", () => {
    expect(pairCardPayments([bank, { ...card, mayBePayment: false }])).toEqual(
      [],
    );
    expect(pairCardPayments([bank, { ...card, date: "2030-01-10" }])).toEqual(
      [],
    );
  });

  const existing: LedgerRow = {
    id: "row-1",
    accountId: "checking",
    date: "2030-01-10",
    amountCents: -700n,
    pending: false,
    merchant: "Shop",
    statement: null,
    sourceIds: { csv: "c1" },
  };
  const incoming = {
    source: "simplefin",
    sourceId: "s1",
    accountId: "checking",
    date: "2030-01-12",
    amountCents: -700n,
    pending: false,
    merchant: "Shop",
    statement: null,
  };

  test("recognizes a row another source already reported", () => {
    expect(findExistingRows(incoming, [existing])).toEqual([existing]);
    expect(
      findExistingRows({ ...incoming, date: "2030-01-20" }, [existing]),
    ).toEqual([]);
    expect(
      findExistingRows({ ...incoming, accountId: "other" }, [existing]),
    ).toEqual([]);
  });

  test("treats a new id for a pending row as the same purchase posting", () => {
    const pending = {
      ...existing,
      pending: true,
      sourceIds: { simplefin: "p1" },
    };
    expect(findExistingRows(incoming, [pending])).toEqual([pending]);
    expect(findExistingRows({ ...incoming, pending: true }, [pending])).toEqual(
      [],
    );
  });

  test("keeps two identical purchases from one source apart", () => {
    const claimed = { ...existing, sourceIds: { csv: "c1", simplefin: "s1" } };
    expect(
      findExistingRows({ ...incoming, sourceId: "s2" }, [claimed]),
    ).toEqual([]);
    expect(findExistingRows(incoming, [claimed])).toEqual([claimed]);
  });

  test("recognizes a purchase that posted long after it was made", () => {
    const late = { ...incoming, date: "2030-01-20" };
    expect(
      findExistingRows({ ...late, purchaseDate: "2030-01-11" }, [existing]),
    ).toEqual([existing]);
  });

  test("trusts an order number over the date, but not a shop's name", () => {
    const late = { ...incoming, date: "2030-01-17" };
    for (const [statement, count] of [
      ["SHOP MKTPL*7QX41ZP09", 1],
      ["SHOP MKTPL", 0],
      ["SHOP*SUBSCRIPTION", 0],
    ] as const) {
      expect(
        findExistingRows({ ...late, statement }, [{ ...existing, statement }]),
      ).toHaveLength(count);
    }
  });

  const part = (id: string, amountCents: bigint, statement = "SHOP 1") => ({
    ...existing,
    id,
    amountCents,
    statement,
  });

  test("recognizes a charge the ledger holds item by item", () => {
    const parts = [part("a", -300n), part("b", -400n)];
    expect(findExistingRows(incoming, parts)).toEqual(parts);
    expect(findExistingRows(incoming, [...parts, part("c", -950n)])).toEqual(
      parts,
    );
    expect(
      findExistingRows(incoming, [
        part("a", -300n),
        part("b", -400n, "SHOP 2"),
      ]),
    ).toEqual([]);
    // Another shop's charge can equal the sum by chance, even in the same city.
    for (const statement of [null, "PHARMACY 22 EXAMPLE SHOP CITY"]) {
      const other = { ...incoming, merchant: "Example Pharmacy", statement };
      expect(findExistingRows(other, parts)).toEqual([]);
    }
    const claimed = parts.map((row) => ({
      ...row,
      sourceIds: { simplefin: "s1" },
    }));
    expect(findExistingRows(incoming, claimed)).toEqual(claimed);
    expect(findExistingRows({ ...incoming, sourceId: "s2" }, claimed)).toEqual(
      [],
    );
  });
});
