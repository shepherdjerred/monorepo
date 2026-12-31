import { describe, expect, test } from "vitest";
import type { BridgeAccount, BridgeGroup, BridgeRow } from "./bridge-input.ts";
import { buildBridge } from "./bridge.ts";
import type { BalanceReading } from "./share-sales.ts";

const SALE = 600_000n;

function account(
  id: string,
  group: BridgeGroup,
  startCents: bigint | null,
  endCents: bigint | null,
): BridgeAccount {
  return { id, name: id, group, startCents, endCents };
}

function day(value: number): string {
  return `2030-04-${String(value).padStart(2, "0")}`;
}

/** Sale money reaching the bank. */
function sale(id: string, amountCents: bigint, on = 10): BridgeRow {
  return {
    id,
    accountId: "bank",
    flow: "equity_sale",
    amountCents,
    date: day(on),
    isMove: false,
  };
}

function moved(accountId: string, amountCents: bigint, on: number): BridgeRow {
  return {
    id: `${accountId} ${String(on)}`,
    accountId,
    flow: "transfer",
    amountCents,
    date: day(on),
    isMove: true,
  };
}

function reading(
  accountId: string,
  on: number,
  balanceCents: bigint,
): BalanceReading {
  return { accountId, date: day(on), balanceCents };
}

/** The parts of the answer these tests are about. */
function explain(input: Parameters<typeof buildBridge>[0]) {
  const bridge = buildBridge(input);
  const steps = Object.fromEntries(
    bridge.steps.map((step) => [step.id, step.amountCents]),
  );
  return {
    counted: bridge.countedSaleCents,
    uncounted: steps["uncounted_sale"] ?? 0n,
    uncountedIds: bridge.uncountedSaleIds,
    investments: steps["investments"] ?? 0n,
    accounts: steps["accounts"] ?? 0n,
    other: steps["other"] ?? 0n,
  };
}

const NOTHING = {
  counted: 0n,
  uncounted: 0n,
  uncountedIds: [],
  investments: 0n,
  accounts: 0n,
  other: 0n,
};

describe("shares that were counted", () => {
  test("the account they were in fell, so the sale adds nothing", () => {
    expect(
      explain({
        accounts: [
          account("bank", "cash", 0n, SALE),
          account("broker", "investment", 2_000_000n, 1_450_000n),
        ],
        rows: [sale("a", SALE)],
      }),
    ).toEqual({ ...NOTHING, counted: SALE, investments: 50_000n });
  });

  test("a rise later in the month does not hide the fall", () => {
    const input = {
      accounts: [
        account("bank", "cash", 0n, SALE),
        account("broker", "investment", 2_000_000n, 2_100_000n),
      ],
      rows: [sale("a", SALE)],
    };
    expect(explain(input).uncounted).toBe(SALE);
    expect(
      explain({
        ...input,
        readings: [
          reading("broker", 4, 2_010_000n),
          reading("broker", 13, 1_420_000n),
        ],
      }),
    ).toEqual({ ...NOTHING, counted: SALE, investments: 700_000n });
  });

  test("the account was closed after the sale", () => {
    expect(
      explain({
        accounts: [
          account("bank", "cash", 0n, SALE),
          account("broker", "investment", 610_000n, null),
        ],
        rows: [sale("a", SALE)],
      }),
    ).toEqual({ ...NOTHING, counted: SALE, accounts: -10_000n });
  });
});

describe("shares that were not counted", () => {
  test("there is no investment account at all", () => {
    expect(
      explain({
        accounts: [account("bank", "cash", 0n, SALE)],
        rows: [sale("a", SALE)],
      }),
    ).toEqual({ ...NOTHING, uncounted: SALE, uncountedIds: ["a"] });
  });

  test("no counted account fell, so it is not an investment gain", () => {
    expect(
      explain({
        accounts: [
          account("bank", "cash", 0n, SALE),
          account("retirement", "investment", 2_000_000n, 1_970_000n),
        ],
        rows: [sale("a", SALE)],
      }),
    ).toEqual({
      ...NOTHING,
      uncounted: SALE,
      uncountedIds: ["a"],
      investments: -30_000n,
    });
  });

  test("the brokerage reports the sale but its balance never fell", () => {
    // New shares sold at once, or a balance that is out of date.
    expect(
      explain({
        accounts: [
          account("bank", "cash", 0n, SALE),
          account("broker", "investment", 2_000_000n, 2_000_000n),
        ],
        rows: [sale("a", SALE), moved("broker", -SALE, 9)],
      }),
    ).toEqual({ ...NOTHING, uncounted: SALE, uncountedIds: ["a"] });
  });

  test("their account arrived during the month", () => {
    const accounts = [
      account("bank", "cash", 0n, SALE),
      account("broker", "investment", null, 900_000n),
    ];
    const expected = {
      ...NOTHING,
      uncounted: SALE,
      uncountedIds: ["a"],
      accounts: 900_000n,
    };
    const readings = [
      reading("broker", 5, 1_500_000n),
      reading("broker", 12, 900_000n),
    ];
    for (const rows of [
      [sale("a", SALE)],
      [sale("a", SALE), moved("broker", -SALE, 9)],
    ]) {
      expect(explain({ accounts, rows, readings })).toEqual(expected);
    }
  });

  test("a withdrawal that explains the fall is not taken for the sale", () => {
    expect(
      explain({
        accounts: [
          account("bank", "cash", 0n, SALE),
          account("savings", "cash", 0n, 550_000n),
          account("retirement", "investment", 2_000_000n, 1_450_000n),
        ],
        rows: [
          sale("a", SALE),
          moved("retirement", -550_000n, 11),
          moved("savings", 550_000n, 11),
        ],
      }),
    ).toMatchObject({ counted: 0n, uncounted: SALE, investments: 0n });
  });
});

describe("a month with both kinds", () => {
  test("each sale is placed by itself", () => {
    expect(
      explain({
        accounts: [
          account("bank", "cash", 0n, 1_000_000n),
          account("broker", "investment", 2_000_000n, 1_405_000n),
        ],
        rows: [sale("new", 400_000n, 20), sale("held", SALE, 5)],
      }),
    ).toEqual({
      ...NOTHING,
      counted: SALE,
      uncounted: 400_000n,
      uncountedIds: ["new"],
      investments: 5000n,
    });
  });

  test("the dates tell two equal sales apart", () => {
    expect(
      explain({
        accounts: [
          account("bank", "cash", 0n, 2n * SALE),
          account("broker", "investment", 2_000_000n, 1_400_000n),
        ],
        rows: [sale("new", SALE, 5), sale("held", SALE, 22)],
        readings: [
          reading("broker", 8, 2_000_000n),
          reading("broker", 16, 2_000_000n),
          reading("broker", 25, 1_400_000n),
        ],
      }),
    ).toEqual({
      ...NOTHING,
      counted: SALE,
      uncounted: SALE,
      uncountedIds: ["new"],
    });
  });

  test("two sales can come out of one account, or one each", () => {
    const rows = [sale("a", SALE, 5), sale("b", 400_000n, 6)];
    const bank = account("bank", "cash", 0n, 1_000_000n);
    expect(
      explain({
        accounts: [
          bank,
          account("broker", "investment", 2_000_000n, 1_000_000n),
        ],
        rows,
      }),
    ).toEqual({ ...NOTHING, counted: 1_000_000n });
    expect(
      explain({
        accounts: [
          bank,
          account("one", "investment", 700_000n, 100_000n),
          account("two", "investment", 500_000n, 100_000n),
        ],
        rows,
      }),
    ).toEqual({ ...NOTHING, counted: 1_000_000n });
  });
});
