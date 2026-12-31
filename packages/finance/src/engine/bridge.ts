/**
 * Explains one month's change in net worth. The start and end are the same
 * balances the net worth series uses, and the steps always add up to the
 * difference: whatever the ledger cannot explain is its own step, never
 * folded into "the market".
 *
 * Selling shares moves money from an investment account to a bank, so a sale
 * is reported beside the steps and adds nothing to them. Counting it as a gain
 * would need a matching fall in investments that never happened.
 */

import type { FlowType } from "./flows.ts";
import { type Cents, sumCents } from "./money.ts";
import { diffDays } from "./recurring.ts";

export type BridgeGroup =
  | "cash"
  | "card"
  | "loan"
  | "investment"
  | "property"
  | "other";

export type BridgeAccount = {
  readonly id: string;
  readonly name: string;
  readonly group: BridgeGroup;
  /** Signed. Null when the account did not count at that end of the month. */
  readonly startCents: Cents | null;
  readonly endCents: Cents | null;
};

export type BridgeRow = {
  readonly accountId: string;
  readonly date: string; // YYYY-MM-DD
  readonly amountCents: Cents;
  readonly flow: FlowType;
  /** Money crossing between accounts, as opposed to a trade inside one. */
  readonly isMove: boolean;
};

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
  readonly equitySaleCents: Cents;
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
  /** Share sale money that reached a bank. */
  readonly saleProceedsCents: Cents;
};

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
  let saleProceedsCents = 0n;
  for (const row of outside) {
    const twin = [...unmatched].find(
      (other) =>
        other.amountCents === -row.amountCents &&
        Math.abs(diffDays(other.date, row.date)) <= MOVE_WINDOW_DAYS,
    );
    if (row.flow === "equity_sale") {
      saleProceedsCents += row.amountCents;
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
  for (const row of unmatched) {
    byAccount.set(
      row.accountId,
      (byAccount.get(row.accountId) ?? 0n) + row.amountCents,
    );
  }
  return { byAccount, unplacedCents, saleProceedsCents };
}

function investmentStep(ledger: Ledger, moves: InvestmentMoves): BridgeStep {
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
    plainPart("sale_proceeds", moves.saleProceedsCents),
  ]);
}

/** An account's first balance, or its last, is not a gain or a loss. */
function arrivalStep(ledger: Ledger, moves: InvestmentMoves): BridgeStep {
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
            movedIn,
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
function unexplainedParts(ledger: Ledger): readonly BridgePart[] {
  return ledger.accounts.flatMap((account) => {
    const rows = ledger.rowsOf(account.id);
    if (!isCounted(account)) {
      // Its pay and spending count, but there is no balance to match them.
      return [
        accountPart(
          account,
          -total(rows.filter((row) => isPayOrSpending(row))),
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
  const byFlow = (flow: FlowType) =>
    total(rows.filter((row) => row.flow === flow));

  const explained: readonly BridgeStep[] = [
    { id: "pay", amountCents: byFlow("income"), parts: [] },
    { id: "spending", amountCents: byFlow("spending"), parts: [] },
    investmentStep(ledger, moves),
    propertyStep(ledger),
    arrivalStep(ledger, moves),
  ];
  const remainder =
    changeCents - sumCents(explained.map((item) => item.amountCents));
  const known = [...unexplainedParts(ledger), loanPart(ledger)];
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
    equitySaleCents: byFlow("equity_sale"),
  };
}
