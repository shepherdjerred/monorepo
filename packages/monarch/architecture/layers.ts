/** One directory per merchant under `src/lib/`. */
export const vendors = [
  "amazon",
  "apple",
  "brokerage",
  "conservice",
  "costco",
  "equity",
  "loan",
  "paystub",
  "scl",
  "usaa",
  "venmo",
].map((name) => `lib/${name}`);

const shared = [
  "apply",
  "classifier",
  "config",
  "csv",
  "display",
  "enrichment",
  "finance-vault",
  "knowledge",
  "logger",
  "mail",
  "monarch",
  "pdf",
  "purchase-item",
  "sampling",
  "usage",
  "verification",
].map((name) => `lib/${name}`);

/**
 * The entry point and every directory and module directly under `src/lib/`,
 * except tests. `architecture-boundaries.test.ts` asserts that this list equals
 * what is on disk, so a new one fails the suite until it is named here, and
 * naming it makes every boundary below forbid it.
 */
export const layers = ["index", ...vendors, ...shared];

/** Everything a layer may not import, written as what it may. */
export function everythingExcept(...allowed: string[]): string[] {
  return layers.filter((layer) => !allowed.includes(layer));
}
