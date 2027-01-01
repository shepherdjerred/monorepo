import {
  lastDayOfMonth,
  shiftYearMonth,
} from "@shepherdjerred/finance/engine/months.ts";

/** Date strings are Pacific ledger days. Use UTC only for calendar arithmetic. */
export function shiftDay(day: string, delta: number): string {
  const date = new Date(`${day}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + delta);
  return date.toISOString().slice(0, 10);
}

/** Always project from the original anchor so leap days and month ends recover. */
export function shiftMonths(anchor: string, delta: number): string {
  const month = shiftYearMonth(anchor.slice(0, 7), delta);
  const projected = `${month}${anchor.slice(7)}`;
  const last = lastDayOfMonth(month);
  return projected > last ? last : projected;
}

/** Inclusive range containing day. An anniversary may fall before the first observed fee. */
export function periodContaining(day: string, anchor: string, months: number) {
  const delta =
    (Number(day.slice(0, 4)) - Number(anchor.slice(0, 4))) * 12 +
    Number(day.slice(5, 7)) -
    Number(anchor.slice(5, 7));
  let offset = Math.floor(delta / months) * months;
  if (shiftMonths(anchor, offset) > day) offset -= months;
  return {
    start: shiftMonths(anchor, offset),
    end: shiftDay(shiftMonths(anchor, offset + months), -1),
  };
}
