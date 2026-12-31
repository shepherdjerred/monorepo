/**
 * Explains one month's change in net worth. The start and end are the same
 * balances the net worth series uses, and the steps always add up to the
 * difference: whatever the ledger cannot explain is its own step, never
 * folded into "the market".
 *
 * Selling shares that were already counted moves money from an investment
 * account to a bank, so such a sale is reported beside the steps and adds
 * nothing to them. Selling shares that were not counted adds to net worth, so
 * it is a step of its own. `share-sales.ts` tells the two apart.
 */

import type { BridgeAccount, BridgeGroup, BridgeRow } from "./bridge-input.ts";
import type { FlowType } from "./flows.ts";
import { type Cents, sumCents } from "./money.ts";
import { diffDays } from "./recurring.ts";
import {
  type BalanceReading,
  type PlacedSale,
  placeSales,
  type SaleMoney,
  soldFrom,
} from "./share-sales.ts";

export type BridgePartKind =
  /** One account's own change, after everything else explained. */
  | "account"
  | "money_moved_in"
  | "sale_proceeds"
  /** What loan balances did beyond the payments: mostly interest and timing. */
  | "loans"
  /** Money that left one account and was never seen arriving in another. */
  | "one_sided_moves";

export type BridgePart = {
  readonly kind: BridgePartKind;
  readonly accountId: string | null;
  readonly name: string | null;
  readonly amountCents: Cents;
};

export type BridgeStepId =
  | "pay"
  /** Money from shares that were in no counted account. */
  | "uncounted_sale"
  | "spending"
  | "investments"
  | "property"
  | "accounts"
  | "other";

export type BridgeStep = {
  readonly id: BridgeStepId;
  readonly amountCents: Cents;
  readonly parts: readonly BridgePart[];
};

export type Bridge = {
  readonly startCents: Cents;
  readonly endCents: Cents;
  readonly changeCents: Cents;
  readonly steps: readonly BridgeStep[];
  /** Moved from shares to cash; not a step because it changes no total. */
  readonly countedSaleCents: Cents;
  /** The rows behind the `uncounted_sale` step. */
  readonly uncountedSaleIds: readonly string[];
};

/** The two sides of one move post within days of each other. */
const MOVE_WINDOW_DAYS = 5;

function change(account: BridgeAccount): Cents {
  return (account.endCents ?? 0n) - (account.startCents ?? 0n);
}

/** Counted at both ends, so its change is a real one. */
function isSettled(account: BridgeAccount): boolean {
  return account.startCents !== null && account.endCents !== null;
}

function isCounted(account: BridgeAccount): boolean {
  return account.startCents !== null || account.endCents !== null;
}

function total(rows: readonly BridgeRow[]): Cents {
  return sumCents(rows.map((row) => row.amountCents));
}

function isPayOrSpending(row: BridgeRow): boolean {
  return row.flow === "income" || row.flow === "spending";
}

function accountPart(account: BridgeAccount, amountCents: Cents): BridgePart {
  return {
    kind: "account",
    accountId: account.id,
    name: account.name,
    amountCents,
  };
}

function plainPart(kind: BridgePartKind, amountCents: Cents): BridgePart {
  return { kind, accountId: null, name: null, amountCents };
}

function step(id: BridgeStepId, parts: readonly BridgePart[]): BridgeStep {
  return {
    id,
    amountCents: sumCents(parts.map((part) => part.amountCents)),
    parts: parts.filter((part) => part.amountCents !== 0n),
  };
}

type Ledger = {
  readonly accounts: readonly BridgeAccount[];
  readonly rowsOf: (accountId: string) => readonly BridgeRow[];
  readonly groupOf: (accountId: string) => BridgeGroup;
  readonly rows: readonly BridgeRow[];
};

type InvestmentMoves = {
  /** Net money each investment account recorded arriving, sales aside. */
  readonly byAccount: ReadonlyMap<string, Cents>;
  /** Money a bank sent to investments that no investment account recorded. */
  readonly unplacedCents: Cents;
  /** Share sale money that left the investments. */
  readonly sales: readonly SaleMoney[];
};

/**
 * A brokerage may record the sale itself and then the money leaving. Together
 * they are one sale, whose shares may have been new.
 */
function takeSalesThatLeft(
  ledger: Ledger,
  unmatched: Set<BridgeRow>,
): readonly SaleMoney[] {
  const counted = new Set(
    ledger.accounts
      .filter((account) => account.group === "investment" && isCounted(account))
      .map((account) => account.id),
  );
  return ledger.rows.flatMap((row) => {
    if (row.flow !== "equity_sale" || !counted.has(row.accountId)) return [];
    const twin = [...unmatched].find(
      (other) =>
        other.accountId === row.accountId &&
        other.amountCents === -row.amountCents &&
        other.date >= row.date &&
        diffDays(row.date, other.date) <= MOVE_WINDOW_DAYS,
    );
    if (twin === undefined) return [];
    unmatched.delete(twin);
    return [{ row, twin }];
  });
}

/** Each move once, though the bank and the brokerage may both report it. */
function investmentMoves(ledger: Ledger): InvestmentMoves {
  const inside = ledger.rows.filter(
    (row) => row.isMove && ledger.groupOf(row.accountId) === "investment",
  );
  const outside = ledger.rows.filter(
    (row) =>
      (row.flow === "investment" || row.flow === "equity_sale") &&
      ledger.groupOf(row.accountId) !== "investment",
  );
  const unmatched = new Set(inside);
  const byAccount = new Map<string, Cents>();
  let unplacedCents = 0n;
  const sales: SaleMoney[] = [];
  for (const row of outside) {
    const twin = [...unmatched].find(
      (other) =>
        other.amountCents === -row.amountCents &&
        Math.abs(diffDays(other.date, row.date)) <= MOVE_WINDOW_DAYS,
    );
    if (row.flow === "equity_sale") {
      sales.push({ row, twin: twin ?? null });
      if (twin !== undefined) unmatched.delete(twin);
    } else if (twin === undefined) {
      unplacedCents -= row.amountCents;
    } else {
      unmatched.delete(twin);
      byAccount.set(
        twin.accountId,
        (byAccount.get(twin.accountId) ?? 0n) + twin.amountCents,
      );
    }
  }
  sales.push(...takeSalesThatLeft(ledger, unmatched));
  for (const row of unmatched) {
    byAccount.set(
      row.accountId,
      (byAccount.get(row.accountId) ?? 0n) + row.amountCents,
    );
  }
  return { byAccount, unplacedCents, sales };
}

function investmentStep(
  ledger: Ledger,
  moves: InvestmentMoves,
  sales: readonly PlacedSale[],
): BridgeStep {
  const settled = ledger.accounts.filter(
    (account) => account.group === "investment" && isSettled(account),
  );
  const movedIn = sumCents(
    settled.map((account) => moves.byAccount.get(account.id) ?? 0n),
  );
  return step("investments", [
    ...settled.map((account) =>
      accountPart(
        account,
        change(account) -
          total(
            ledger.rowsOf(account.id).filter((row) => isPayOrSpending(row)),
          ),
      ),
    ),
    plainPart(
      "money_moved_in",
      -movedIn - (settled.length > 0 ? moves.unplacedCents : 0n),
    ),
    plainPart("sale_proceeds", soldFrom(sales, settled)),
  ]);
}

/** An account's first balance, or its last, is not a gain or a loss. */
function arrivalStep(
  ledger: Ledger,
  moves: InvestmentMoves,
  sales: readonly PlacedSale[],
): BridgeStep {
  const arrived = ledger.accounts.filter(
    (account) => isCounted(account) && !isSettled(account),
  );
  const hasSettledInvestment = ledger.accounts.some(
    (account) => account.group === "investment" && isSettled(account),
  );
  let unplaced = hasSettledInvestment ? 0n : moves.unplacedCents;
  return step(
    "accounts",
    arrived.map((account) => {
      const rows = ledger.rowsOf(account.id);
      if (account.group === "investment") {
        const movedIn = (moves.byAccount.get(account.id) ?? 0n) + unplaced;
        unplaced = 0n;
        return accountPart(
          account,
          change(account) -
            total(rows.filter((row) => isPayOrSpending(row))) -
            movedIn +
            soldFrom(sales, [account]),
        );
      }
      const explained =
        account.group === "loan"
          ? rows.filter((row) => isPayOrSpending(row))
          : rows;
      return accountPart(account, change(account) - total(explained));
    }),
  );
}

function propertyStep(ledger: Ledger): BridgeStep {
  return step(
    "property",
    ledger.accounts
      .filter((account) => account.group === "property" && isSettled(account))
      .map((account) =>
        accountPart(
          account,
          change(account) - total(ledger.rowsOf(account.id)),
        ),
      ),
  );
}

function loanPart(ledger: Ledger): BridgePart {
  const loans = ledger.accounts.filter(
    (account) => account.group === "loan" && isSettled(account),
  );
  const balances = sumCents(
    loans.map(
      (account) =>
        change(account) -
        total(ledger.rowsOf(account.id).filter((row) => isPayOrSpending(row))),
    ),
  );
  const payments = total(
    ledger.rows.filter(
      (row) =>
        row.flow === "debt_payment" && ledger.groupOf(row.accountId) !== "loan",
    ),
  );
  return plainPart("loans", balances + payments);
}

/** Balances that moved without rows to match, account by account. */
function unexplainedParts(
  ledger: Ledger,
  sales: readonly PlacedSale[],
): readonly BridgePart[] {
  const sold = new Set(sales.map((sale) => sale.row));
  return ledger.accounts.flatMap((account) => {
    const rows = ledger.rowsOf(account.id);
    if (!isCounted(account)) {
      // Its pay, sales and spending count, with no balance to match them.
      return [
        accountPart(
          account,
          -total(rows.filter((row) => isPayOrSpending(row) || sold.has(row))),
        ),
      ];
    }
    const isPlain =
      account.group === "cash" ||
      account.group === "card" ||
      account.group === "other";
    return isPlain && isSettled(account)
      ? [accountPart(account, change(account) - total(rows))]
      : [];
  });
}

export function buildBridge(input: {
  readonly accounts: readonly BridgeAccount[];
  readonly rows: readonly BridgeRow[];
  /** Investment balances read during the month, to date a fall with. */
  readonly readings?: readonly BalanceReading[];
}): Bridge {
  const { accounts, rows } = input;
  const groups = new Map(
    accounts.map((account) => [account.id, account.group]),
  );
  const byAccount = Map.groupBy(rows, (row) => row.accountId);
  const ledger: Ledger = {
    accounts,
    rows,
    rowsOf: (accountId) => byAccount.get(accountId) ?? [],
    groupOf: (accountId) => {
      const group = groups.get(accountId);
      if (group === undefined) throw new Error(`Unknown account ${accountId}`);
      return group;
    },
  };

  const startCents = sumCents(accounts.map((a) => a.startCents ?? 0n));
  const endCents = sumCents(accounts.map((a) => a.endCents ?? 0n));
  const changeCents = endCents - startCents;
  const moves = investmentMoves(ledger);
  const sales = placeSales({
    sales: moves.sales,
    accounts,
    readings: input.readings ?? [],
    rowsOf: ledger.rowsOf,
  });
  const uncounted = sales
    .filter((sale) => sale.accountId === null)
    .map((sale) => sale.row);
  const byFlow = (flow: FlowType) =>
    total(rows.filter((row) => row.flow === flow));

  const explained: readonly BridgeStep[] = [
    { id: "pay", amountCents: byFlow("income"), parts: [] },
    { id: "uncounted_sale", amountCents: total(uncounted), parts: [] },
    { id: "spending", amountCents: byFlow("spending"), parts: [] },
    investmentStep(ledger, moves, sales),
    propertyStep(ledger),
    arrivalStep(ledger, moves, sales),
  ];
  const remainder =
    changeCents - sumCents(explained.map((item) => item.amountCents));
  const known = [...unexplainedParts(ledger, sales), loanPart(ledger)];
  const other = step("other", [
    ...known,
    plainPart(
      "one_sided_moves",
      remainder - sumCents(known.map((part) => part.amountCents)),
    ),
  ]);

  return {
    startCents,
    endCents,
    changeCents,
    steps: [...explained, other].filter(
      (item) =>
        item.id === "pay" ||
        item.id === "spending" ||
        item.amountCents !== 0n ||
        item.parts.length > 0,
    ),
    countedSaleCents: byFlow("equity_sale") - total(uncounted),
    uncountedSaleIds: uncounted.map((row) => row.id),
  };
}
