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
import { signedBalanceCents } from "@shepherdjerred/finance/engine/net-worth.ts";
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
  /** Positive when money is owed; negative when the bank owes it. */
  readonly owed: number;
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
  | "isAsset"
  | "balanceCents"
  | "availableCents"
  | "creditLimitCents"
  | "creditLimitSource"
  | "creditLimitAsOf"
>;

function owedCents(row: CardAccount): Cents {
  return -signedBalanceCents(row, row.balanceCents);
}

function toUse(owed: Cents, limit: Cents): CardUse {
  return {
    limit: centsToDollars(limit),
    available: centsToDollars(limit - owed),
    // A credit balance uses none of the limit.
    usedBps: ratioBps(maxCents(owed, 0n), limit),
  };
}

export function toCardView(row: CardAccount, isSynced: boolean): CardView {
  const owed = owedCents(row);
  const { creditLimitCents: limit, availableCents: available } = row;
  return {
    owed: centsToDollars(owed),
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
  // One card's credit does not pay another's debt.
  const used = sumCents(known.map((card) => maxCents(card.owed, 0n)));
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
            usedBps: ratioBps(used, limit),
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
