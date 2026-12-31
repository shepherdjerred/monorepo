import { describe, expect, test } from "vitest";
import { findExistingRow, pairCardPayments } from "./matching.ts";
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
    sourceIds: { csv: "c1" },
  };
  const incoming = {
    source: "simplefin",
    sourceId: "s1",
    accountId: "checking",
    date: "2030-01-12",
    amountCents: -700n,
    pending: false,
  };

  test("recognizes a row another source already reported", () => {
    expect(findExistingRow(incoming, [existing])?.id).toBe("row-1");
    expect(
      findExistingRow({ ...incoming, date: "2030-01-20" }, [existing]),
    ).toBeNull();
    expect(
      findExistingRow({ ...incoming, accountId: "other" }, [existing]),
    ).toBeNull();
  });

  test("treats a new id for a pending row as the same purchase posting", () => {
    const pending = {
      ...existing,
      pending: true,
      sourceIds: { simplefin: "p1" },
    };
    expect(findExistingRow(incoming, [pending])?.id).toBe("row-1");
    expect(
      findExistingRow({ ...incoming, pending: true }, [pending]),
    ).toBeNull();
  });

  test("keeps two identical purchases from one source apart", () => {
    const claimed = { ...existing, sourceIds: { csv: "c1", simplefin: "s1" } };
    expect(
      findExistingRow({ ...incoming, sourceId: "s2" }, [claimed]),
    ).toBeNull();
    expect(findExistingRow(incoming, [claimed])?.id).toBe("row-1");
  });
});
