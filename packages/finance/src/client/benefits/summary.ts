import {
  cents,
  daysBetween,
  shortDay,
} from "@shepherdjerred/finance/client/format.ts";
import type {
  AccountBenefits,
  PerkSummary,
  Cadence,
} from "@shepherdjerred/finance/engine/benefits/types.ts";

export const cadenceNames: Record<Cadence, string> = {
  month: "Monthly",
  quarter: "Quarterly",
  half: "Twice a year",
  year: "Yearly",
  once: "One time",
  anniversary: "Membership year",
  fourYears: "Every four years",
};

export function money(amount: number) {
  return cents(amount / 100);
}

export function priceText(item: AccountBenefits) {
  if (item.settings.waived === true) return "Fee waived";
  if (item.price === null) return "Price unknown";
  if (item.productId === "prime-visa" && item.price > 0)
    return `No card fee · Prime ${money(item.price)}/${item.billing}`;
  if (item.price === 0) return "No fee";
  return `${money(item.price)}/${item.billing}`;
}

export function setupLabel(id: string) {
  if (id === "uber-cash") return "Receiving monthly Uber Cash";
  if (id === "birthday") return "Birthday on file";
  return "Enrolled";
}

export function setupStatus(item: AccountBenefits, perk: PerkSummary) {
  if (item.settings.dismissed?.includes(perk.id) === true) return "Hidden";
  if (
    item.settings.confirmed?.includes(perk.id) === true ||
    item.settings.enrollments?.[perk.id] !== undefined
  )
    return setupLabel(perk.id);
  return null;
}

export function target(
  item: AccountBenefits,
  perk: PerkSummary,
  period?: string,
) {
  return { owner: item.account.id, benefit: perk.id, period };
}

type Reminder = {
  title: string;
  note: string;
  date: string;
  amount?: number;
  priority: number;
  status?: PerkSummary["status"];
  detail: ReturnType<typeof target> | { account: string };
};

function soon(date: string, today: string) {
  return date >= today && daysBetween(today, date) <= 30;
}

function purchaseChecks(item: AccountBenefits, perk: PerkSummary): Reminder[] {
  const rows: Reminder[] = [];
  for (const row of perk.evidence) {
    if (
      row.role !== "purchase" ||
      row.status === undefined ||
      !["Needs verification", "Investigate", "Partial", "Likely used"].includes(
        row.status,
      )
    )
      continue;
    rows.push({
      title:
        row.status === "Investigate"
          ? "Check missing credit"
          : row.status === "Partial"
            ? "Check partial credit"
            : "Verify purchase",
      note: `${perk.name} · ${item.account.name} · ${row.label}`,
      date: row.date,
      priority: row.status === "Investigate" ? 0 : 1,
      status: row.status,
      detail: target(item, perk, row.date),
      ...(row.expected === undefined ? {} : { amount: row.expected }),
    });
  }
  return rows;
}

function deadlines(
  item: AccountBenefits,
  perk: PerkSummary,
  today: string,
): Reminder[] {
  if (perk.end < today) return [];
  const note = `${perk.name} · ${item.account.name}`;
  const base = {
    note,
    date: perk.end,
    detail: target(item, perk),
    status: perk.status,
  };
  if (perk.enrollment === true && setupStatus(item, perk) === null) {
    return [{ ...base, title: "Check enrollment", priority: 3 }];
  }
  if (perk.remaining !== null && perk.remaining > 0 && soon(perk.end, today)) {
    return [
      { ...base, title: "Allowance ends", priority: 2, amount: perk.remaining },
    ];
  }
  return [];
}

export function reminders(
  accounts: readonly AccountBenefits[],
  today: string,
  current: boolean,
) {
  const rows: Reminder[] = [];
  for (const item of accounts) {
    const { account, renewal, price } = item;
    if (
      current &&
      renewal !== null &&
      price !== 0 &&
      !account.closed &&
      item.settings.waived !== true &&
      soon(renewal, today)
    ) {
      rows.push({
        title: "Check renewal",
        note: `${account.name} · ${priceText(item)} projected`,
        date: renewal,
        priority: 2,
        detail: { account: account.id },
      });
    }
    for (const perk of item.perks) {
      if (item.settings.dismissed?.includes(perk.id) === true) continue;
      rows.push(...purchaseChecks(item, perk));
      if (current && !account.closed)
        rows.push(...deadlines(item, perk, today));
    }
  }
  return rows.toSorted(
    (a, b) => a.priority - b.priority || a.date.localeCompare(b.date),
  );
}

export function range(start: string, end: string) {
  return `${shortDay(start, end)} – ${shortDay(end, "")}`;
}
