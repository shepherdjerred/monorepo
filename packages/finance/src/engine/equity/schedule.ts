import type {
  DocumentRecords,
  Grant,
  Release,
  ShareSale,
} from "@shepherdjerred/finance/documents/records.ts";
import { sumCents } from "@shepherdjerred/finance/engine/money.ts";

export type Settlement = { date: string; amount: number };
type Tranche = { date: string; shares: number };

export type Upcoming = {
  date: string;
  shares: number;
  grants: Tranche[];
  rate: number | null;
  rateDate: string | null;
};

function awardHistory(
  releases: Release[],
  sales: ShareSale[],
  transactions: Settlement[],
) {
  const dates = Map.groupBy(releases, (r) => r.vestDate);
  const ordered = [...dates.keys()].toSorted().reverse();
  return ordered.map((date, index) => {
    const rows = dates.get(date) ?? [];
    const gross = Number(sumCents(rows.map((r) => r.grossValueCents))) / 100;
    const tax = Number(sumCents(rows.map((r) => r.taxesWithheldCents))) / 100;
    const withheld = rows.reduce((sum, r) => sum + r.sharesWithheld, 0);
    const net = rows.reduce((sum, r) => sum + r.netShares, 0);
    // Earlier sales can be delayed until the next trading window. Require
    // matching quantities in that case. A nearby ledger sale is only a hint.
    // Never reuse the same sale across two adjacent releases.
    const next = ordered[index - 1];
    const later = (day: string, n: number) =>
      day >= date &&
      (next === undefined || day < next) &&
      Date.parse(day) - Date.parse(date) <= n * 86_400_000;
    const matches = sales.filter(
      (s) => s.quantity === net && later(s.soldDate, 90),
    );
    const sale = matches.length === 1 ? matches[0] : undefined;
    const nearby = transactions.filter((t) => later(t.date, 10));
    const settlement =
      sale === undefined
        ? nearby.length === 1
          ? nearby[0]
          : null
        : { date: sale.soldDate, amount: Number(sale.proceedsCents) / 100 };
    return {
      date,
      gross,
      tax,
      withheld,
      net,
      rate: gross > 0 ? tax / gross : null,
      settlement: settlement ?? null,
      matchedShares: sale !== undefined,
    };
  });
}

function quarter(date: string) {
  return Math.floor((Number(date.slice(5, 7)) - 1) / 3);
}

function future(
  grants: Grant[],
  releases: Release[],
  today: string,
  history: ReturnType<typeof awardHistory>,
): Upcoming[] {
  const days = new Map<string, Tranche[]>();
  for (const g of grants) {
    for (const vest of g.schedule) {
      if (
        vest.date <= g.asOf ||
        vest.date < today ||
        releases.some(
          (r) => r.grantId === g.grantId && r.vestDate === vest.date,
        )
      )
        continue;
      const group = days.get(vest.date) ?? [];
      group.push({ date: g.grantDate, shares: vest.shares });
      days.set(vest.date, group);
    }
  }
  const prior = history.filter(
    (h) => h.rate !== null && h.rate >= 0 && h.rate <= 1,
  );
  return [...days.entries()]
    .toSorted(([a], [b]) => a.localeCompare(b))
    .map(([date, rows]) => {
      const match =
        prior.find((h) => quarter(h.date) === quarter(date)) ?? prior[0];
      return {
        date,
        grants: rows,
        shares: rows.reduce((sum, r) => sum + r.shares, 0),
        rate: match?.rate ?? null,
        rateDate: match?.date ?? null,
      };
    });
}

/** Imports overlap. Use the newest complete workbook as a snapshot and
 * replace each award's release once, irrespective of the CSV's date range. */
export function schedule(
  records: DocumentRecords[],
  transactions: Settlement[],
  today: string,
) {
  const grants =
    records
      .flatMap((doc) =>
        doc.type === "grants"
          ? [doc.items.filter((g) => g.symbol === "PINS")]
          : [],
      )
      .toReversed()
      .toSorted((a, b) =>
        (b[0]?.asOf ?? "").localeCompare(a[0]?.asOf ?? ""),
      )[0] ?? [];
  const releases = records
    .flatMap((doc) => (doc.type === "vests" ? doc.items : []))
    .filter((r) => r.symbol === "PINS" && r.vestDate <= today);
  const trades = records
    .flatMap((doc) => (doc.type === "share-sales" ? doc.items : []))
    .filter((s) => s.symbol === "PINS");
  const rows = [
    ...new Map(releases.map((r) => [r.grantId + ":" + r.vestDate, r])).values(),
  ];
  const sales = new Map(
    trades.map((s) => [s.soldDate + ":" + String(s.proceedsCents), s]),
  );
  const history = awardHistory(rows, [...sales.values()], transactions);
  const asOf = grants[0]?.asOf ?? null;
  const reportedValue =
    asOf === null
      ? null
      : Number(sumCents(grants.map((g) => g.valueCents))) / 100;
  return {
    today,
    asOf,
    reportedValue,
    reportedShares: grants.reduce((sum, g) => sum + g.unvested, 0),
    history,
    upcoming: future(grants, rows, today, history),
  };
}
