/** Arithmetic on YYYY-MM months. */

export function shiftYearMonth(month: string, deltaMonths: number): string {
  const parts = month.split("-");
  const year = Number(parts[0]);
  const monthNum = Number(parts[1]);
  if (!Number.isInteger(year) || !Number.isInteger(monthNum)) {
    throw new RangeError(`Invalid YYYY-MM month: "${month}"`);
  }
  const totalMonths = year * 12 + (monthNum - 1) + deltaMonths;
  const targetYear = Math.floor(totalMonths / 12);
  const targetMonth = ((totalMonths % 12) + 12) % 12;
  return `${String(targetYear).padStart(4, "0")}-${String(targetMonth + 1).padStart(2, "0")}`;
}

/** Every month from first to last, both included. */
export function monthsBetween(first: string, last: string): string[] {
  const months: string[] = [];
  for (let month = first; month <= last; month = shiftYearMonth(month, 1)) {
    months.push(month);
  }
  return months;
}

export function lastDayOfMonth(month: string): string {
  const next = new Date(`${shiftYearMonth(month, 1)}-01T00:00:00.000Z`);
  return new Date(next.getTime() - 86_400_000).toISOString().slice(0, 10);
}
