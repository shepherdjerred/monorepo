import { computeDedupHash } from "@shepherdjerred/finance/connectors/ports/dedup.ts";
import {
  ConnectorDriftError,
  parseDecimalDollarsToCents,
  type AccountType,
  type AssetClass,
  type NormalizedHolding,
  type NormalizedTransaction,
} from "@shepherdjerred/finance/connectors/ports/types.ts";
import {
  SECURITY_ASSET_CLASSES,
  type Activity,
  type Connection,
  type Position,
  type RawAccount,
} from "./snaptrade-schemas.ts";

export const ADAPTER_KEY = "snaptrade";

export function drift(endpoint: string, message: string): ConnectorDriftError {
  return new ConnectorDriftError("schema_drift", {
    adapterKey: ADAPTER_KEY,
    endpoint,
    message,
  });
}

export function toCents(
  value: number | string,
  field: string,
  endpoint: string,
): number {
  return parseDecimalDollarsToCents(value, {
    adapterKey: ADAPTER_KEY,
    field,
    endpoint,
  });
}

export function textOr(
  value: string | null | undefined,
  fallback: string,
): string {
  const text = value?.trim() ?? "";
  return text === "" ? fallback : text;
}

export function mapAccountType(account: RawAccount): AccountType {
  const label = `${account.raw_type ?? ""} ${account.display_name ?? ""}`
    .replaceAll("_", " ")
    .toLowerCase();
  switch (account.kind) {
    case "line_of_credit":
      return /heloc|home equity|line of credit|loan/u.test(label)
        ? "loan"
        : "credit_card";
    case "mortgage":
      return "loan";
    case "annuity":
      return "other";
    case "deposit":
      if (/check/u.test(label)) return "checking";
      return /saving|money market|certificate/u.test(label)
        ? "savings"
        : "cash";
    case "investment":
      if (/\b401\s*\(?k\b/u.test(label)) return "retirement_401k";
      if (/\bhsa\b|health savings/u.test(label)) return "hsa";
      if (/\b529\b|college savings/u.test(label)) return "education_529";
      if (/crypto|digital\s*asset/u.test(label)) return "crypto";
      return "brokerage";
  }
}

export type AsOf = { readonly asOf: string; readonly source: string };

/**
 * When the brokerage data was really refreshed. SnapTrade cannot read a
 * brokerage after its connection is disabled, so `disabled_date` is the latest
 * the data can be, and the only evidence when no refresh time is reported.
 */
export function resolveAsOf(
  connection: Connection,
  refreshedAt: string | null | undefined,
  source: string,
): AsOf | undefined {
  const disabledAt = connection.disabled ? connection.disabled_date : undefined;
  const refreshed = refreshedAt ?? undefined;
  if (
    typeof disabledAt === "string" &&
    (refreshed === undefined || Date.parse(refreshed) > Date.parse(disabledAt))
  ) {
    return { asOf: disabledAt, source: "connection_disabled_date" };
  }
  return refreshed === undefined ? undefined : { asOf: refreshed, source };
}

type HeldInstrument = {
  readonly symbol: string;
  readonly name: string;
  readonly assetClass: AssetClass;
  readonly currency?: string | null | undefined;
  readonly multiplier: number;
};

function describeInstrument(
  instrument: Position["instrument"],
): HeldInstrument | undefined {
  if (instrument.kind === "cash") {
    const { code } = instrument;
    return {
      symbol: code,
      name: code,
      assetClass: "cash",
      currency: code,
      multiplier: 1,
    };
  }
  if (!("symbol" in instrument)) return undefined;
  const { symbol } = instrument;
  const name = textOr(instrument.description, symbol);
  return instrument.kind === "option"
    ? {
        symbol,
        name,
        assetClass: "other",
        multiplier: Number(instrument.multiplier),
      }
    : {
        symbol,
        name,
        assetClass: SECURITY_ASSET_CLASSES[instrument.kind],
        currency: instrument.currency,
        multiplier: 1,
      };
}

/** Undefined when the position has no market value the account owns. */
export function toHolding(
  position: Position,
  context: {
    readonly accountId: string;
    readonly accountCurrency: string;
    readonly asOf: string;
    readonly endpoint: string;
  },
): NormalizedHolding | undefined {
  const { endpoint } = context;
  const held = describeInstrument(position.instrument);
  const price =
    position.price ?? (held?.assetClass === "cash" ? "1" : undefined);
  if (held === undefined || price === undefined || position.units == null) {
    return undefined;
  }
  const quantity = Number(position.units);
  const valueAt = (perUnit: string, field: string): number =>
    toCents(quantity * held.multiplier * Number(perUnit), field, endpoint);
  const currency =
    position.currency ?? held.currency ?? context.accountCurrency;
  return {
    accountExternalId: context.accountId,
    security: {
      symbol: held.symbol.toUpperCase(),
      name: held.name,
      assetClass: held.assetClass,
      currency: currency.toUpperCase(),
    },
    quantity,
    ...(position.cost_basis == null
      ? {}
      : { costBasisCents: valueAt(position.cost_basis, "cost_basis") }),
    marketPriceCents: toCents(price, "price", endpoint),
    marketValueCents: valueAt(price, "market_value"),
    asOf: context.asOf,
    adapterKey: ADAPTER_KEY,
  };
}

/** Ledger categories. Types not listed here wait for review. */
const ACTIVITY_CATEGORIES: Readonly<Record<string, string>> = {
  BUY: "Buy",
  REI: "Buy",
  SELL: "Sell",
  DIVIDEND: "Dividends & Capital Gains",
  STOCK_DIVIDEND: "Dividends & Capital Gains",
  INTEREST: "Interest",
  CONTRIBUTION: "Transfer",
  WITHDRAWAL: "Transfer",
  TRANSFER: "Transfer",
  FEE: "Financial Fees",
};

function toTransaction(
  raw: RawAccount,
  activity: Activity,
  endpoint: string,
): NormalizedTransaction | undefined {
  const { amount, currency } = activity;
  if (amount === null || amount === 0 || currency === null) return undefined;
  const posted = activity.settlement_date ?? activity.trade_date;
  if (posted == null) {
    throw drift(endpoint, "Activity has no settlement or trade date");
  }
  const postedDate = posted.slice(0, 10);
  const amountCents = toCents(amount, "amount", endpoint);
  const description = textOr(activity.description, activity.type);
  // Card activity types (POSDEBIT, PAYMENT) are not spending categories.
  const category =
    raw.kind === "investment"
      ? ACTIVITY_CATEGORIES[activity.type.toUpperCase()]
      : undefined;
  return {
    externalId: textOr(activity.external_reference_id, activity.id),
    accountExternalId: raw.id,
    dedupHash: computeDedupHash({
      accountId: raw.id,
      postedDate,
      amountCents,
      merchantOrStatement: description,
    }),
    postedDate,
    ...(activity.trade_date == null
      ? {}
      : { authorizedDate: activity.trade_date.slice(0, 10) }),
    amountCents,
    currency: currency.code.toUpperCase(),
    merchantName: description,
    statementDescription: description,
    pending: false,
    ...(category === undefined ? {} : { category }),
    adapterKey: ADAPTER_KEY,
    rawHint: activity.type,
  };
}

/**
 * `amount` is the cash effect on the account for every kind, so a credit card
 * charge is already negative and a payment to the card positive. Activities
 * without a cash effect are left out.
 *
 * Separate activities can share a day, amount and description (split order
 * fills). Repeats get an ordinal so the ledger keeps each one, while the first
 * still matches the same transaction from another provider.
 */
export function toTransactions(
  raw: RawAccount,
  activities: readonly Activity[],
  endpoint: string,
): NormalizedTransaction[] {
  const seen = new Map<string, number>();
  return activities.flatMap((activity) => {
    const transaction = toTransaction(raw, activity, endpoint);
    if (transaction === undefined) return [];
    const occurrence = (seen.get(transaction.dedupHash) ?? 0) + 1;
    seen.set(transaction.dedupHash, occurrence);
    if (occurrence === 1) return [transaction];
    const dedupHash = computeDedupHash({
      accountId: raw.id,
      postedDate: transaction.postedDate,
      amountCents: transaction.amountCents,
      merchantOrStatement: transaction.merchantName,
      externalHint: `occurrence-${String(occurrence)}`,
    });
    return [{ ...transaction, dedupHash }];
  });
}
