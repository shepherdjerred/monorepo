/**
 * What a transaction means for cash flow. A category alone is not enough: loan
 * payments and retirement contributions leave a bank account without being
 * spending, and a stock sale is not ordinary income.
 */

import { type Cents, ratioBps } from "./money.ts";

export type CategoryType = "income" | "expense" | "transfer";

export type FlowType =
  | "income"
  | "equity_sale"
  | "spending"
  | "debt_payment"
  | "investment"
  | "transfer";

/** `bank` holds spendable cash; money inside `retirement` is never cash flow. */
export type AccountKind =
  | "bank"
  | "card"
  | "loan"
  | "investment"
  | "retirement"
  | "other";

export type FlowTransaction = {
  readonly amountCents: Cents; // positive = inflow, negative = outflow
  readonly categoryName: string | null;
  readonly categoryType: CategoryType | null;
  readonly merchantName: string;
  readonly isTransfer: boolean;
  readonly accountKind: AccountKind;
  readonly flowOverride?: FlowType | null;
};

const INCOME_CATEGORIES = new Set([
  "paychecks",
  "interest",
  "business income",
  "other income",
  "dividends & capital gains",
  "rewards",
]);
const TRANSFER_CATEGORIES = new Set([
  "transfer",
  "credit card payment",
  "balance adjustments",
]);
const DEBT_CATEGORIES = new Set([
  "loan repayment",
  "auto payment",
  "student loans",
  "mortgage",
]);
const INVESTMENT_CATEGORIES = new Set(["buy", "investment contribution"]);
const EQUITY_SALE_CATEGORIES = new Set(["rsu sale", "stock sale"]);
/** Brokerages name a share sale after the security, e.g. "Example Inc Class A". */
const SHARE_CLASS_PATTERN = /\b(?:class|cl) [a-c]\b/iu;

/**
 * What a bank files such a deposit under. Any other category says what the
 * money was, and that wins over a name: a dividend also names the security.
 */
const VAGUE_SALE_CATEGORIES = new Set(["uncategorized", "sell", "interest"]);

const PAYMENT_PATTERN = /\b(?:payment|autopay|pymt|thank you)\b/iu;

const UNCATEGORIZED = "uncategorized";
/** On a loan account, anything else below zero is interest or a fee. */
const LOAN_PAYMENT_CATEGORIES = new Set([...DEBT_CATEGORIES, UNCATEGORIZED]);
const INCOME_NAME_PATTERN = /\b(?:salary|paychecks?|income)$/iu;

/** Whether a bank's wording describes paying a bill rather than a refund. */
export function readsAsPayment(text: string): boolean {
  return PAYMENT_PATTERN.test(text);
}

/** A category's type by name; the sign of its first transaction says nothing. */
export function categoryTypeForName(name: string): CategoryType {
  const key = name.trim().toLowerCase();
  if (TRANSFER_CATEGORIES.has(key)) return "transfer";
  if (
    key === "sell" ||
    INCOME_CATEGORIES.has(key) ||
    EQUITY_SALE_CATEGORIES.has(key) ||
    INCOME_NAME_PATTERN.test(key)
  ) {
    return "income";
  }
  return "expense";
}

/** What filing money under a category claims it did. */
export type CategoryPurpose = CategoryType | "debt payment" | "investment";

export function categoryPurpose(
  name: string,
  type: CategoryType,
): CategoryPurpose {
  // Money in a transfer category is a transfer whatever its name says.
  if (type === "transfer") return type;
  const key = name.trim().toLowerCase();
  if (DEBT_CATEGORIES.has(key)) return "debt payment";
  if (INVESTMENT_CATEGORIES.has(key)) return "investment";
  return type;
}

export function purposeOfName(name: string): CategoryPurpose {
  return categoryPurpose(name, categoryTypeForName(name));
}

/** The far side of a payment or trade, already counted where the cash moved. */
function isInternalMove(tx: FlowTransaction, category: string): boolean {
  if (tx.isTransfer || tx.categoryType === "transfer") return true;
  switch (tx.accountKind) {
    case "retirement":
      return true;
    case "loan":
      // Lenders report a payment with either sign.
      return tx.amountCents > 0n || LOAN_PAYMENT_CATEGORIES.has(category);
    case "card":
      return (
        tx.amountCents > 0n &&
        (DEBT_CATEGORIES.has(category) ||
          (category === UNCATEGORIZED && readsAsPayment(tx.merchantName)))
      );
    case "investment":
      return (
        INVESTMENT_CATEGORIES.has(category) ||
        (category === UNCATEGORIZED && !isEquitySale(tx, category))
      );
    case "bank":
    case "other":
      return false;
  }
}

function isEquitySale(tx: FlowTransaction, category: string): boolean {
  if (EQUITY_SALE_CATEGORIES.has(category)) return true;
  if (tx.amountCents <= 0n) return false;
  const sellsShares =
    category === "sell" &&
    (tx.accountKind === "investment" || tx.accountKind === "other");
  return (
    sellsShares ||
    // Money back on a card is a refund, as from a class at a studio.
    (tx.accountKind !== "card" &&
      VAGUE_SALE_CATEGORIES.has(category) &&
      SHARE_CLASS_PATTERN.test(tx.merchantName))
  );
}

export function classifyFlow(tx: FlowTransaction): FlowType {
  if (tx.flowOverride !== undefined && tx.flowOverride !== null) {
    return tx.flowOverride;
  }
  const category = tx.categoryName?.trim().toLowerCase() ?? UNCATEGORIZED;
  if (isInternalMove(tx, category)) return "transfer";
  if (isEquitySale(tx, category)) return "equity_sale";
  if (INVESTMENT_CATEGORIES.has(category)) return "investment";
  if (DEBT_CATEGORIES.has(category)) return "debt_payment";
  // "Uncategorized" says nothing, whatever type its category row has.
  if (category === UNCATEGORIZED || tx.categoryType === null) {
    // Money back on a card is a refund, not income.
    return tx.amountCents > 0n && tx.accountKind !== "card"
      ? "income"
      : "spending";
  }
  return tx.categoryType === "income" ? "income" : "spending";
}

export type FlowTotals = {
  readonly incomeCents: Cents;
  readonly equitySaleCents: Cents;
  readonly spendingCents: Cents;
  readonly debtPaymentCents: Cents;
  readonly investmentCents: Cents;
  /** Income minus spending; debt payments and investments are kept money. */
  readonly savedCents: Cents;
  readonly savedWithEquityCents: Cents;
  /** Null when there was no income to take a share of. */
  readonly savingsRateBps: number | null;
  readonly savingsRateWithEquityBps: number | null;
};

export function totalFlows(
  rows: readonly { readonly flow: FlowType; readonly amountCents: Cents }[],
): FlowTotals {
  const net: Record<FlowType, Cents> = {
    income: 0n,
    equity_sale: 0n,
    spending: 0n,
    debt_payment: 0n,
    investment: 0n,
    transfer: 0n,
  };
  for (const row of rows) net[row.flow] += row.amountCents;

  const incomeCents = net.income;
  const equitySaleCents = net.equity_sale;
  const spendingCents = -net.spending; // refunds reduce spending
  const savedCents = incomeCents - spendingCents;
  const savedWithEquityCents = savedCents + equitySaleCents;
  const incomeWithEquity = incomeCents + equitySaleCents;
  return {
    incomeCents,
    equitySaleCents,
    spendingCents,
    debtPaymentCents: -net.debt_payment,
    investmentCents: -net.investment,
    savedCents,
    savedWithEquityCents,
    savingsRateBps: incomeCents > 0n ? ratioBps(savedCents, incomeCents) : null,
    savingsRateWithEquityBps:
      incomeWithEquity > 0n
        ? ratioBps(savedWithEquityCents, incomeWithEquity)
        : null,
  };
}
