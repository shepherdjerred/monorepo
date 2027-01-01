/** Only cash crossing the account boundary changes money invested. */
export type Activity = {
  date: string;
  cents: bigint;
  memo: string;
  category: string;
  kind: string;
};
type Bucket = "employee" | "employer" | "unassigned" | "other" | "unknown";
export type CashFlow = { date: string; cents: bigint; bucket: Bucket };
function contributionSource(memo: string): Bucket {
  return /\b(?:employer|company|match(?:ing)?)\b/iu.test(memo)
    ? "employer"
    : /\b(?:employee|payroll|roth|pre[ -]?tax|deferral)\b/iu.test(memo)
      ? "employee"
      : "unassigned";
}

function classify(row: Activity): CashFlow | null {
  const { date, memo, category, kind, cents } = row;
  if (cents === 0n) return null;
  if (/\b(?:roll[ -]?over|internal transfer)\b/iu.test(memo))
    return { date, cents, bucket: "other" };
  const buy = kind === "BUY" || category === "Buy";
  if (
    kind === "CONTRIBUTION" ||
    category === "Investment Contribution" ||
    /\b(?:contributions?|employer match)\b/iu.test(memo)
  ) {
    const bucket = contributionSource(memo);
    return { date, cents: buy && cents < 0n ? -cents : cents, bucket };
  }
  if (
    buy ||
    ["SELL", "DIVIDEND", "REI", "INTEREST", "FEE", "STOCK_DIVIDEND"].includes(
      kind,
    ) ||
    [
      "Sell",
      "Dividends & Capital Gains",
      "Interest",
      "Financial Fees",
      "RSU Sale",
      "Stock Sale",
    ].includes(category)
  )
    return null;
  if (
    category === "Transfer" ||
    ["TRANSFER", "WITHDRAWAL", "DEPOSIT"].includes(kind) ||
    /\b(?:deposit|withdrawal|transfer)\b/iu.test(memo)
  )
    return { date, cents, bucket: "other" };
  return { date, cents, bucket: "unknown" };
}

/** Some retirement feeds switch from a credit to a purchase described as
 * "contribution". On the handover day they can send both sides. Pair one
 * purchase per matching credit while retaining independent equal deposits. */
export function accountFlows(rows: readonly Activity[]): CashFlow[] {
  const flows: CashFlow[] = [];
  const purchases: CashFlow[] = [];
  const available = new Map<string, CashFlow[]>();
  const key = (item: CashFlow) => item.date + "/" + String(item.cents);
  for (const row of rows) {
    const item = classify(row);
    if (item === null) continue;
    if (row.cents < 0n && item.cents > 0n) {
      purchases.push(item);
      continue;
    }
    if (
      item.cents > 0n &&
      item.bucket !== "unknown" &&
      !/\b(?:roll[ -]?over|internal transfer)\b/iu.test(row.memo)
    ) {
      const deposits = available.get(key(item)) ?? [];
      deposits.push(item);
      available.set(key(item), deposits);
    }
    flows.push(item);
  }
  for (const purchase of purchases) {
    const k = key(purchase);
    const credit = available.get(k)?.shift();
    if (credit === undefined) flows.push(purchase);
    else if (credit.bucket === "other" || credit.bucket === "unassigned")
      credit.bucket = purchase.bucket;
  }
  return flows.toSorted((a, b) => a.date.localeCompare(b.date));
}
