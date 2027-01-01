import { addCadenceToDate } from "@shepherdjerred/finance/engine/recurring.ts";
import { periodContaining, shiftMonths, shiftDay } from "./periods.ts";
import { summarizePerk } from "./claims.ts";
import type {
  AccountBenefits,
  BenefitAccount,
  Decision,
  Entry,
  Evidence,
  Product,
  Setting,
} from "./types.ts";

export type SummaryInput = {
  account: BenefitAccount;
  product: Product;
  entries: Entry[];
  settings: Setting;
  decisions: Decision[];
  today: string;
  year: number;
  membership: boolean;
};

export function feeEvidence(
  entry: Entry,
  product: Product,
  decisions: Decision[],
): Evidence | null {
  const decision = decisions.find(
    (d) => d.perkId === "fee" && d.transactionId === entry.id,
  );
  const reserved = decisions.some(
    (d) =>
      d.perkId !== "fee" &&
      (d.action === "confirm" || d.action === "link") &&
      (d.transactionId === entry.id || d.creditId === entry.id),
  );
  if (reserved) return null;
  const matched =
    product.fee?.test(entry.statement) === true ||
    product.fee?.test(entry.merchant) === true;
  if (
    decision?.action === "reject" ||
    (!matched && decision?.action !== "confirm")
  )
    return null;
  return {
    id: entry.id,
    date: entry.date,
    amount: entry.amount,
    label: entry.merchant,
    role: "fee",
    reason:
      decision === undefined
        ? "Statement matches the product fee"
        : "Confirmed fee",
    ...(decision === undefined ? {} : { decisionId: decision.id }),
  };
}

function reportRange(input: SummaryInput, anniversary: string | null) {
  const { year, today, membership } = input;
  if (membership && anniversary !== null) {
    const current = periodContaining(today, anniversary, 12);
    const offset = (year - Number(today.slice(0, 4))) * 12;
    return periodContaining(
      shiftMonths(current.start, offset + 1),
      anniversary,
      12,
    );
  }
  return { start: String(year) + "-01-01", end: String(year) + "-12-31" };
}

function renewalDate(input: SummaryInput, latest: Evidence | undefined) {
  const { account, settings, product, today } = input;
  if (account.closed || settings.waived === true) return null;
  if (settings.anniversary !== undefined && product.billing === "year") {
    return shiftDay(periodContaining(today, settings.anniversary, 12).end, 1);
  }
  if (latest === undefined) return null;
  return addCadenceToDate(
    latest.date,
    product.billing === "year" ? "annual" : "monthly",
  );
}

const INTEREST = /\binterest\b/i;

export function summarize(input: SummaryInput): AccountBenefits {
  const { account, product, settings, today } = input;
  const decisions = input.decisions.filter(
    (d) => d.perkId === "fee" || product.perks.some((p) => p.id === d.perkId),
  );
  const visible = input.entries.filter(
    (e) =>
      e.date <= today &&
      (settings.since === undefined || e.date >= settings.since),
  );
  const entries = [...new Map(visible.map((e) => [e.id, e])).values()].toSorted(
    (a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id),
  );
  const fees = new Map<string, Evidence>();
  for (const entry of entries) {
    const fee = feeEvidence(entry, product, decisions);
    if (fee !== null) fees.set(entry.id, fee);
  }
  const latest = [...fees.values()].findLast((e) => e.amount < 0);
  const anniversary =
    settings.anniversary ??
    (product.billing === "year" ? latest?.date : undefined) ??
    null;
  const { start, end } = reportRange(input, anniversary);
  const inRange = (e: { date: string }) => e.date >= start && e.date <= end;
  const paid = [...fees.values()].filter((e) => e.date <= end && e.amount < 0);
  const lastFee = paid.at(-1);
  const previous = paid.at(-2);
  const charges = [...fees.values()].filter((e) => inRange(e));
  const claimed = new Set(fees.keys());
  const perks = [];
  for (const versions of Map.groupBy(product.perks, (p) => p.id).values()) {
    const result = summarizePerk({
      versions,
      entries,
      decisions,
      settings,
      anniversary,
      start,
      end,
      today,
      stale: account.stale,
      claimed,
    });
    if (result !== null) perks.push(result);
  }
  const rewards = perks
    .filter((p) => p.kind === "reward")
    .reduce((n, p) => n + p.received, 0);
  const credits = perks
    .filter((p) => p.kind !== "reward" && p.kind !== "match")
    .reduce((n, p) => n + p.received, 0);
  const debt = account.type === "credit_card" || account.type === "loan";
  const interest = entries
    .filter(
      (e) =>
        inRange(e) &&
        (debt ? e.amount < 0 : e.amount > 0) &&
        !claimed.has(e.id) &&
        INTEREST.test(e.statement + " " + e.merchant),
    )
    .reduce((n, e) => n + Math.abs(e.amount), 0);
  return {
    account,
    productId: product.id,
    name: product.name,
    url: product.url,
    price: product.price,
    billing: product.billing,
    anniversary,
    renewal: renewalDate(input, latest),
    fees: charges.reduce((n, e) => n - e.amount, 0),
    credits,
    rewards,
    interest,
    start,
    end,
    incomplete:
      account.stale || entries[0] === undefined || entries[0].date > start,
    settings,
    decisions,
    charges,
    ...(lastFee === undefined ? {} : { lastFee }),
    ...(previous === undefined ? {} : { previousFee: -previous.amount }),
    perks,
  };
}
