import * as fc from "fast-check";
import { describe, expect, test } from "vitest";
import type { BridgeAccount, BridgeGroup, BridgeRow } from "./bridge-input.ts";
import { type Bridge, buildBridge } from "./bridge.ts";
import type { FlowType } from "./flows.ts";
import { sumCents } from "./money.ts";

function account(
  id: string,
  group: BridgeGroup,
  startCents: bigint | null,
  endCents: bigint | null,
): BridgeAccount {
  return { id, name: id, group, startCents, endCents };
}

function row(
  accountId: string,
  flow: FlowType,
  amountCents: bigint,
  day = 10,
): BridgeRow {
  return {
    id: `${accountId} ${flow} ${String(amountCents)} ${String(day)}`,
    accountId,
    flow,
    amountCents,
    date: `2030-04-${String(day).padStart(2, "0")}`,
    isMove: flow === "transfer",
  };
}

function amounts(bridge: Bridge): Readonly<Record<string, bigint>> {
  return Object.fromEntries(
    bridge.steps.map((step) => [step.id, step.amountCents]),
  );
}

describe("property: the steps always add up to the change", () => {
  const groups: readonly BridgeGroup[] = [
    "cash",
    "card",
    "loan",
    "investment",
    "property",
    "other",
  ];
  const flows: readonly FlowType[] = [
    "income",
    "equity_sale",
    "spending",
    "debt_payment",
    "investment",
    "transfer",
  ];
  const cents = fc.bigInt({ min: -5_000_000n, max: 5_000_000n });
  const balance = fc.option(cents, { nil: null });
  const day = fc
    .integer({ min: 1, max: 28 })
    .map((value) => `2030-04-${String(value).padStart(2, "0")}`);
  const ledgerArb = fc
    .uniqueArray(fc.integer({ min: 0, max: 20 }), {
      minLength: 1,
      maxLength: 8,
    })
    .chain((ids) =>
      fc.record({
        accounts: fc.tuple(
          ...ids.map((id) =>
            fc.record({
              id: fc.constant(`a${String(id)}`),
              name: fc.constant(`Account ${String(id)}`),
              group: fc.constantFrom(...groups),
              startCents: balance,
              endCents: balance,
            }),
          ),
        ),
        rows: fc.array(
          fc.record({
            id: fc.uuid(),
            accountId: fc.constantFrom(...ids.map((id) => `a${String(id)}`)),
            date: day,
            // Few distinct amounts, so moves often look like pairs.
            amountCents: fc.oneof(cents, fc.constantFrom(5000n, -5000n)),
            flow: fc.constantFrom(...flows),
            isMove: fc.boolean(),
          }),
          { maxLength: 30 },
        ),
        readings: fc.array(
          fc.record({
            accountId: fc.constantFrom(...ids.map((id) => `a${String(id)}`)),
            date: day,
            balanceCents: cents,
          }),
          { maxLength: 10 },
        ),
      }),
    );

  test("to the cent, and so do the parts of each step", () => {
    fc.assert(
      fc.property(ledgerArb, (ledger) => {
        const bridge = buildBridge(ledger);
        const net = (side: "startCents" | "endCents") =>
          sumCents(ledger.accounts.map((item) => item[side] ?? 0n));
        expect(bridge.startCents).toBe(net("startCents"));
        expect(bridge.endCents).toBe(net("endCents"));
        expect(
          bridge.startCents +
            sumCents(bridge.steps.map((step) => step.amountCents)),
        ).toBe(bridge.endCents);
        for (const step of bridge.steps) {
          if (step.parts.length === 0) continue;
          expect(sumCents(step.parts.map((part) => part.amountCents))).toBe(
            step.amountCents,
          );
        }
        // Every sale is in exactly one of the two figures.
        expect(
          bridge.countedSaleCents + (amounts(bridge)["uncounted_sale"] ?? 0n),
        ).toBe(
          sumCents(
            ledger.rows
              .filter((item) => item.flow === "equity_sale")
              .map((item) => item.amountCents),
          ),
        );
      }),
      { numRuns: 500 },
    );
  });
});

describe("what each step means", () => {
  test("a month the ledger explains fully leaves nothing over", () => {
    const bridge = buildBridge({
      accounts: [
        account("bank", "cash", 100_000n, 250_000n),
        account("card", "card", -20_000n, -30_000n),
        account("loan", "loan", -500_000n, -460_000n),
        account("broker", "investment", 1_000_000n, 1_130_000n),
        account("car", "property", 900_000n, 880_000n),
      ],
      rows: [
        row("bank", "income", 500_000n),
        row("bank", "spending", -190_000n),
        row("card", "spending", -30_000n),
        // Paying the card moves money; it is not spending again.
        row("bank", "transfer", -20_000n),
        row("card", "transfer", 20_000n),
        row("bank", "debt_payment", -40_000n),
        row("bank", "investment", -100_000n),
      ],
    });
    expect(amounts(bridge)).toEqual({
      pay: 500_000n,
      spending: -220_000n,
      investments: 30_000n,
      property: -20_000n,
    });
  });

  test("selling counted shares neither raises net worth nor looks like a loss", () => {
    const sale = 600_000n;
    const rows = [row("bank", "equity_sale", sale)];
    const bridge = buildBridge({
      accounts: [
        account("bank", "cash", 0n, sale),
        account("broker", "investment", 2_000_000n, 2_000_000n - sale + 5000n),
      ],
      rows,
    });
    expect(bridge.countedSaleCents).toBe(sale);
    expect(bridge.changeCents).toBe(5000n);
    expect(amounts(bridge)).toEqual({
      pay: 0n,
      spending: 0n,
      investments: 5000n,
    });

    // The brokerage may report the same money leaving, or keep the cash.
    const twoSided = buildBridge({
      accounts: [
        account("bank", "cash", 0n, sale),
        account("broker", "investment", 2_000_000n, 2_000_000n - sale + 5000n),
      ],
      rows: [...rows, row("broker", "transfer", -sale, 12)],
    });
    expect(amounts(twoSided)["investments"]).toBe(5000n);
    const keptInside = buildBridge({
      accounts: [account("broker", "investment", 2_000_000n, 2_005_000n)],
      rows: [row("broker", "equity_sale", sale)],
    });
    expect(amounts(keptInside)["investments"]).toBe(5000n);
  });

  test("shares that arrive and sell in one month are new money", () => {
    const sale = 600_000n;
    const month = (startCents: bigint, endCents: bigint) =>
      buildBridge({
        accounts: [
          account("bank", "cash", 0n, sale),
          account("broker", "investment", startCents, endCents),
        ],
        rows: [
          row("broker", "equity_sale", sale, 10),
          row("broker", "transfer", -sale, 11),
          row("bank", "transfer", sale, 11),
        ],
      });
    const fresh = month(0n, 0n);
    expect(amounts(fresh)).toEqual({
      pay: 0n,
      uncounted_sale: sale,
      spending: 0n,
    });
    expect(fresh.countedSaleCents).toBe(0n);

    // Shares held since last month only changed their form.
    const held = month(2_000_000n, 2_000_000n - sale + 5000n);
    expect(amounts(held)).toEqual({
      pay: 0n,
      spending: 0n,
      investments: 5000n,
    });
    expect(held.countedSaleCents).toBe(sale);
  });

  test("money moved into investments is not a gain, whoever reports it", () => {
    const accounts = [
      account("bank", "cash", 100_000n, 0n),
      account("broker", "investment", 0n, 110_000n),
    ];
    const bank = row("bank", "investment", -100_000n);
    const broker = row("broker", "transfer", 100_000n, 13);
    for (const rows of [[bank], [bank, broker]]) {
      expect(amounts(buildBridge({ accounts, rows }))["investments"]).toBe(
        10_000n,
      );
    }
  });

  test("a new account's opening balance is kept apart", () => {
    const bridge = buildBridge({
      accounts: [
        account("bank", "cash", 100_000n, 100_000n),
        account("old savings", "cash", null, 700_000n),
        account("closed card", "card", -5000n, null),
      ],
      rows: [row("old savings", "income", 2000n)],
    });
    expect(amounts(bridge)).toEqual({
      pay: 2000n,
      spending: 0n,
      accounts: 703_000n,
    });
  });

  test("what nothing explains is labelled, with the accounts behind it", () => {
    const bridge = buildBridge({
      accounts: [
        account("bank", "cash", 100_000n, 90_000n),
        account("loan", "loan", -500_000n, -470_000n),
      ],
      rows: [
        row("bank", "debt_payment", -32_000n),
        row("bank", "transfer", -1000n),
      ],
    });
    const other = bridge.steps.find((step) => step.id === "other");
    expect(other?.amountCents).toBe(20_000n);
    expect(other?.parts).toEqual([
      {
        kind: "account",
        accountId: "bank",
        name: "bank",
        amountCents: 23_000n,
      },
      { kind: "loans", accountId: null, name: null, amountCents: -2000n },
      {
        kind: "one_sided_moves",
        accountId: null,
        name: null,
        amountCents: -1000n,
      },
    ]);
  });
});
