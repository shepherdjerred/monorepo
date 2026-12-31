/** What a card owes against its limit. A limit nobody knows stays unknown. */

import type {
  Account as PrismaAccount,
  CreditLimitSource,
} from "#generated/prisma/client.ts";
import {
  type Cents,
  maxCents,
  ratioBps,
  sumCents,
} from "@shepherdjerred/finance/engine/money.ts";
import {
  centsToDollars,
  formatFullDate,
} from "@shepherdjerred/finance/server/prisma-store-mappers.ts";

export type CardUse = {
  readonly limit: number;
  /** Negative when more is owed than the limit. */
  readonly available: number;
  readonly usedBps: number;
};

export type CardView = {
  readonly owed: number;
  /** What the bank owes, after a refund or paying too much. */
  readonly credit: number;
  readonly use: CardUse | null;
  readonly limitSource: CreditLimitSource | null;
  /** The day the limit was true. */
  readonly limitAsOf: string | null;
  /**
   * What the source calls available, while no limit is known. Whether that is
   * the credit left depends on the bank, so a person has to say.
   */
  readonly reportedAvailable: number | null;
};

/** One card's credit does not pay another's debt, so credits are left out. */
export type CardTotals = {
  readonly cards: number;
  readonly owed: number;
  /** Only the cards whose limit is known; null when none is. */
  readonly known:
    | (CardUse & { readonly cards: number; readonly owed: number })
    | null;
};

type CardAccount = Pick<
  PrismaAccount,
  | "balanceCents"
  | "availableCents"
  | "creditLimitCents"
  | "creditLimitSource"
  | "creditLimitAsOf"
>;

/** A credit owes nothing. It is not a negative debt. */
function owedCents(row: CardAccount): Cents {
  return maxCents(-row.balanceCents, 0n);
}

function toUse(owed: Cents, limit: Cents): CardUse {
  return {
    limit: centsToDollars(limit),
    available: centsToDollars(limit - owed),
    usedBps: ratioBps(owed, limit),
  };
}

export function toCardView(row: CardAccount, isSynced: boolean): CardView {
  const owed = owedCents(row);
  const { creditLimitCents: limit, availableCents: available } = row;
  return {
    owed: centsToDollars(owed),
    credit: centsToDollars(maxCents(row.balanceCents, 0n)),
    use: limit === null ? null : toUse(owed, limit),
    limitSource: row.creditLimitSource,
    limitAsOf:
      row.creditLimitAsOf === null ? null : formatFullDate(row.creditLimitAsOf),
    reportedAvailable:
      // It belongs to the balance it came with, not to one typed in later.
      isSynced && limit === null && available !== null && available > 0n
        ? centsToDollars(available)
        : null,
  };
}

export function toCardTotals(rows: readonly CardAccount[]): CardTotals {
  const known = rows.flatMap((row) =>
    row.creditLimitCents === null
      ? []
      : [{ owed: owedCents(row), limit: row.creditLimitCents }],
  );
  const owed = sumCents(known.map((card) => card.owed));
  const limit = sumCents(known.map((card) => card.limit));
  return {
    cards: rows.length,
    owed: centsToDollars(sumCents(rows.map((row) => owedCents(row)))),
    known:
      known.length === 0
        ? null
        : {
            cards: known.length,
            owed: centsToDollars(owed),
            ...toUse(owed, limit),
          },
  };
}

/** What a sync writes. A limit typed in stays until a source sends one. */
export function syncedLimit(
  balance: {
    readonly availableCents?: number | undefined;
    readonly limitCents?: number | undefined;
  },
  readOn: Date,
) {
  const { availableCents, limitCents } = balance;
  return {
    availableCents:
      availableCents === undefined ? null : BigInt(availableCents),
    ...(limitCents === undefined || limitCents <= 0
      ? {}
      : {
          creditLimitCents: BigInt(limitCents),
          creditLimitSource: "reported" as const,
          creditLimitAsOf: readOn,
        }),
  };
}
