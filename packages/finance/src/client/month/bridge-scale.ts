/** Lays the month's steps out between the two net worth figures. */

import { dollars, longMonth } from "@shepherdjerred/finance/client/format.ts";
import type { Figure } from "@shepherdjerred/finance/client/search.ts";
import type { MonthDetail } from "@shepherdjerred/finance/server/ledger/months.ts";

export type BridgeBar = {
  readonly figure: Figure;
  readonly label: string;
  readonly note: string;
  readonly amount: number;
  /** Money that changed form: drawn hollow, and the running total stays put. */
  readonly isMove: boolean;
  /** From 0 at the low end of the scale to 1 at its high end. */
  readonly from: number;
  readonly to: number;
};

export type BridgeLayout = {
  readonly low: number;
  readonly high: number;
  readonly start: { readonly amount: number; readonly at: number };
  readonly end: { readonly amount: number; readonly at: number };
  readonly bars: readonly BridgeBar[];
};

type Step = NonNullable<MonthDetail["bridge"]>["steps"][number];

const LABELS: Readonly<
  Record<
    Step["id"],
    { readonly label: string; readonly up: string; readonly down: string }
  >
> = {
  pay: { label: "Pay", up: "and other income", down: "money paid back" },
  uncounted_sale: {
    label: "RSU sale",
    up: "from shares Finance was not counting",
    down: "from shares Finance was not counting",
  },
  spending: {
    label: "Spending",
    up: "more refunds than spending",
    down: "everything you spent",
  },
  investments: {
    label: "Investments",
    up: "went up in value",
    down: "went down in value",
  },
  property: {
    label: "Property and cars",
    up: "value updated",
    down: "value updated",
  },
  accounts: {
    label: "New or closed accounts",
    up: "not a gain",
    down: "not a loss",
  },
  other: {
    label: "Other changes",
    up: "not explained by transactions",
    down: "not explained by transactions",
  },
};

const PADDING = 0.06;

export function layOutBridge(
  bridge: NonNullable<MonthDetail["bridge"]>,
): BridgeLayout {
  const { countedSale } = bridge;
  let running = bridge.start;
  const placed = bridge.steps.flatMap((step) => {
    const from = running;
    running += step.amount;
    const text = LABELS[step.id];
    const bar = {
      figure: step.id,
      label: text.label,
      note: step.amount < 0 ? text.down : text.up,
      amount: step.amount,
      isMove: false,
      from,
      to: running,
    };
    if (countedSale === 0 || step.id !== "pay") return [bar];
    return [
      bar,
      {
        figure: "sale" as const,
        label: "RSU sale",
        note: "shares you had became cash",
        amount: countedSale,
        isMove: true,
        from: running,
        to: running - Math.abs(countedSale),
      },
    ];
  });

  const levels = [
    bridge.start,
    bridge.end,
    ...placed.flatMap((bar) => [bar.from, bar.to]),
  ];
  const lowest = Math.min(...levels);
  const highest = Math.max(...levels);
  const padding = (highest - lowest) * PADDING || 1;
  const low = lowest - padding;
  const high = highest + padding;
  const at = (value: number) => (value - low) / (high - low);
  return {
    low,
    high,
    start: { amount: bridge.start, at: at(bridge.start) },
    end: { amount: bridge.end, at: at(bridge.end) },
    bars: placed.map((bar) => ({ ...bar, from: at(bar.from), to: at(bar.to) })),
  };
}

export function figureName(figure: Figure): string {
  switch (figure) {
    case "sale":
      return "RSU sale";
    case "debt":
      return "Debt paid down";
    case "invested":
      return "Invested";
    case "pay":
    case "uncounted_sale":
    case "spending":
    case "investments":
    case "property":
    case "accounts":
    case "other":
      return LABELS[figure].label;
  }
}

export function monthTitle(
  month: string,
  change: number | null,
  today: string,
): string {
  const name = longMonth(month, today);
  if (change === null) return name;
  if (Math.round(change) === 0) return `No change in ${name}`;
  return `${change > 0 ? "Up" : "Down"} ${dollars(Math.abs(change))} in ${name}`;
}
