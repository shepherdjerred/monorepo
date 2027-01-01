import type { Upcoming } from "./schedule.ts";

/** Fractional estimates avoid predicting share rounding elections. Actual
 * releases use the broker's withheld shares and actual settlement instead. */
export function forecast(
  rows: Upcoming[],
  price: number,
  override: number | null,
  fee: number,
) {
  const items = rows.map((row) => {
    const rate = override ?? row.rate;
    const gross = row.shares * price;
    const withheld = rate === null ? null : row.shares * rate;
    const net =
      withheld === null
        ? null
        : Math.max(0, (row.shares - withheld) * price - fee);
    return { ...row, rate, gross, withheld, net };
  });
  const shares = items.reduce((sum, r) => sum + r.shares, 0);
  const gross = shares * price;
  const net = items.some((r) => r.net === null)
    ? null
    : items.reduce((sum, r) => sum + (r.net ?? 0), 0);
  const comparison = items.reduce(
    (sum, r) => sum + Math.max(0, r.gross * 0.63 - fee),
    0,
  );
  return { items, shares, gross, net, comparison };
}
