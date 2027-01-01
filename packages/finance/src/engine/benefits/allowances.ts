import { periodContaining, shiftDay } from "./periods.ts";
import type { BenefitPeriod, Decision, Entry, Perk, Setting } from "./types.ts";

export type ClaimContext = {
  versions: Perk[];
  entries: Entry[];
  decisions: Decision[];
  settings: Setting;
  anniversary: string | null;
  start: string;
  end: string;
  today: string;
  stale: boolean;
  claimed: Set<string>;
};
export function effective(perk: Perk, day: string) {
  return (
    (perk.from === undefined || day >= perk.from) &&
    (perk.until === undefined || day <= perk.until)
  );
}

function dates(perk: Perk, day: string, anniversary: string | null) {
  const anchor = perk.from ?? "0001-01-01";
  switch (perk.cadence) {
    case "once":
      return { start: anchor, end: perk.until ?? "9999-12-31" };
    case "anniversary":
      return periodContaining(day, anniversary ?? "2000-01-01", 12);
    case "fourYears":
      return periodContaining(day, anniversary ?? perk.from ?? day, 48);
    case "month":
      return periodContaining(day, "2000-01-01", 1);
    case "quarter":
      return periodContaining(day, "2000-01-01", 3);
    case "half":
      return periodContaining(day, "2000-01-01", 6);
    case "year":
      return periodContaining(day, "2000-01-01", 12);
  }
}

export type Bucket = { perk: Perk; period: BenefitPeriod; uncertain: boolean };

export function allowance(
  perk: Perk,
  day: string,
  anniversary: string | null,
): Bucket {
  const range = dates(perk, day, anniversary);
  const start =
    perk.from !== undefined && range.start < perk.from
      ? perk.from
      : range.start;
  const end =
    perk.until !== undefined && range.end > perk.until ? perk.until : range.end;
  const uncertain =
    anniversary === null &&
    (perk.cadence === "anniversary" || perk.cadence === "fourYears");
  const cap = uncertain
    ? null
    : day.slice(5, 7) === "12"
      ? (perk.decemberCap ?? perk.cap)
      : perk.cap;
  return {
    perk,
    uncertain,
    period: {
      start,
      end,
      cap,
      received: 0,
      used: 0,
      pending: 0,
      remaining: cap,
      status: uncertain ? "Needs verification" : "Available",
    },
  };
}

/** Include the surrounding purchase and credit periods, then select the report slice. */
export function buildPeriods(ctx: ClaimContext) {
  const buckets: Bucket[] = [];
  const last = ctx.today < ctx.end ? ctx.today : ctx.end;
  for (const perk of ctx.versions) {
    let day = ctx.start;
    if (ctx.settings.since !== undefined && ctx.settings.since > day)
      day = ctx.settings.since;
    if (perk.from !== undefined && perk.from > day) day = perk.from;
    while (day <= last && effective(perk, day)) {
      const bucket = allowance(perk, day, ctx.anniversary);
      buckets.push(bucket);
      if (bucket.period.end >= last) break;
      day = shiftDay(bucket.period.end, 1);
    }
  }
  return buckets;
}
