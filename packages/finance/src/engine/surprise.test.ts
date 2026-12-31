import { describe, expect, it } from "vitest";
import {
  findSurprises,
  merchantKey,
  severityOf,
  type SurpriseInput,
} from "./surprise.ts";

let ids = 0;
function row(
  date: string,
  dollars: number,
  merchantName = "Example Shop",
  over: Partial<SurpriseInput> = {},
): SurpriseInput {
  ids += 1;
  return {
    id: `row-${String(ids)}`,
    accountId: "card",
    date,
    amountCents: BigInt(Math.round(dollars * 100)),
    merchantName,
    isMove: false,
    ...over,
  };
}

/** Old enough that a new shop stands out. */
const LONG_AGO = row("2029-01-01", -10, "Somewhere Else");

/** What is unusual about the last row. */
function judgeLast(...rows: readonly SurpriseInput[]) {
  const last = rows.at(-1);
  if (last === undefined) throw new Error("Expected a row");
  return findSurprises([LONG_AGO, ...rows], new Set([last.id])).get(last.id);
}

describe("a first time", () => {
  it("is a merchant with nothing before it", () => {
    expect(judgeLast(row("2030-04-01", -8))).toEqual([{ kind: "first_time" }]);
    expect(judgeLast(row("2030-01-01", -8), row("2030-04-01", -8))).toEqual([]);
  });

  it("ignores the store number, but not the name", () => {
    expect(
      judgeLast(
        row("2030-01-01", -8, "EXAMPLE SHOP #0412"),
        row("2030-04-01", -8, "Example Shop 0977"),
      ),
    ).toEqual([]);
    expect(merchantKey("365 Market")).toBe("market");
    expect(merchantKey("7-Eleven")).toBe("7 eleven");
    expect(merchantKey("4471")).toBe("4471");
  });

  it("says nothing while the ledger itself is new", () => {
    const early = row("2029-03-01", -8);
    expect(
      findSurprises([LONG_AGO, early], new Set([early.id])).get(early.id),
    ).toEqual([]);
  });

  it("treats money in from a shop apart from money out", () => {
    expect(judgeLast(row("2030-01-01", -8), row("2030-04-01", 8))).toEqual([
      { kind: "first_time" },
    ]);
  });

  it("is only for the first of several", () => {
    const first = row("2030-04-01", -8);
    const second = row("2030-04-09", -9);
    const found = findSurprises(
      [LONG_AGO, first, second],
      new Set([first.id, second.id]),
    );
    expect(found.get(second.id)).toEqual([]);
  });
});

const visits = (...amounts: readonly number[]) =>
  amounts.map((amount, index) =>
    row(`2030-02-${String(index * 5 + 1).padStart(2, "0")}`, -amount),
  );

describe("a larger amount", () => {
  it("is at least twice the usual, and more than small change", () => {
    const usual = visits(30, 40, 35, 45);
    expect(judgeLast(...usual, row("2030-04-01", -95))).toEqual([
      { kind: "larger", usualCents: 4000n },
    ]);
    expect(judgeLast(...usual, row("2030-04-01", -70))).toEqual([]);
    expect(judgeLast(...visits(4, 5, 4, 5), row("2030-04-01", -15))).toEqual(
      [],
    );
  });

  it("needs a few visits, and none as large among them", () => {
    expect(judgeLast(...visits(30, 40, 35), row("2030-04-01", -95))).toEqual(
      [],
    );
    expect(
      judgeLast(...visits(30, 40, 35, 45, 120), row("2030-04-01", -95)),
    ).toEqual([]);
  });
});

describe("a duplicate", () => {
  it("is the same amount, shop and account within three days", () => {
    const first = row("2030-04-01", -42.5);
    expect(judgeLast(first, row("2030-04-04", -42.5))).toEqual([
      { kind: "duplicate", otherId: first.id, otherDate: "2030-04-01" },
    ]);
    expect(judgeLast(first, row("2030-04-05", -42.5))).toEqual([]);
    expect(judgeLast(first, row("2030-04-02", -42.51))).toEqual([]);
    expect(
      judgeLast(
        first,
        row("2030-04-02", -42.5, undefined, { accountId: "bank" }),
      ),
    ).toEqual([]);
  });

  it("blames the later one only", () => {
    const first = row("2030-04-01", -42.5);
    const second = row("2030-04-01", -42.5);
    const found = findSurprises(
      [LONG_AGO, first, second],
      new Set([first.id, second.id]),
    );
    expect(found.get(first.id)).toEqual([{ kind: "first_time" }]);
    expect(found.get(second.id)).toMatchObject([{ kind: "duplicate" }]);
  });

  it("is not a surprise where it is a habit", () => {
    const fares = ["01", "01", "08", "08", "15"].map((day) =>
      row(`2030-04-${day}`, -2.75, "Example Transit"),
    );
    expect(
      judgeLast(...fares, row("2030-04-15", -2.75, "Example Transit")),
    ).toEqual([]);
  });

  it("is the only surprise in moving your own money", () => {
    const move = { isMove: true };
    const first = row("2030-04-01", -500, "Card payment", move);
    expect(judgeLast(first)).toEqual([]);
    expect(
      judgeLast(first, row("2030-04-02", -500, "Card payment", move)),
    ).toMatchObject([{ kind: "duplicate" }]);
  });
});

const bill = (month: number, amount: number) =>
  row(`2030-0${String(month)}-12`, -amount, "Example Stream");

describe("a price rise", () => {
  it("is a regular charge that went up", () => {
    expect(
      judgeLast(bill(1, 15.49), bill(2, 15.49), bill(3, 15.49), bill(4, 17.99)),
    ).toEqual([{ kind: "price_rise", fromCents: 1549n, toCents: 1799n }]);
  });

  it("is news once, and never for a lower price", () => {
    const risen = [bill(1, 15.49), bill(2, 15.49), bill(3, 17.99)];
    expect(judgeLast(...risen, bill(4, 17.99))).toEqual([]);
    expect(
      judgeLast(bill(1, 18), bill(2, 18), bill(3, 18), bill(4, 12)),
    ).toEqual([]);
  });

  it("is not a visit long after the charges stopped", () => {
    expect(
      judgeLast(bill(1, 15.49), bill(2, 15.49), bill(3, 15.49), bill(6, 17.99)),
    ).toEqual([]);
  });

  it("is not a bill that differs every month", () => {
    expect(
      judgeLast(bill(1, 80), bill(2, 95), bill(3, 88), bill(4, 101)),
    ).toEqual([]);
  });
});

it("puts a possible duplicate before a new shop", () => {
  const duplicate = {
    kind: "duplicate",
    otherId: "a",
    otherDate: "2030-04-01",
  } as const;
  const firstTime = { kind: "first_time" } as const;
  expect(severityOf([firstTime, duplicate])).toBeGreaterThan(
    severityOf([firstTime]),
  );
  expect(severityOf([])).toBe(0);
});
