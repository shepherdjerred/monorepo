/** What a page's address can hold. An unknown value is ignored, not an error. */

type Search = Readonly<Record<string, unknown>>;

/** The parts of a month a person can open. */
export const FIGURES = [
  "pay",
  "sale",
  "spending",
  "debt",
  "invested",
  "investments",
  "property",
  "accounts",
  "other",
] as const;
export type Figure = (typeof FIGURES)[number];

/** The one sheet open over a page. Every page can show a transaction. */
export type DetailSearch = {
  readonly tx?: string | undefined;
  readonly account?: string | undefined;
  /** Choosing a category for this transaction. */
  readonly pick?: string | undefined;
  readonly figure?: Figure | undefined;
  /** One category of the `spending` figure. */
  readonly group?: string | undefined;
};

export const NO_DETAIL: DetailSearch = {
  tx: undefined,
  account: undefined,
  pick: undefined,
  figure: undefined,
  group: undefined,
};

export const SHOW_OPTIONS = ["all", "review", "splits", "hidden"] as const;

export type TransactionSearch = {
  readonly search?: string | undefined;
  /** An account's id. */
  readonly in?: string | undefined;
  readonly category?: string | undefined;
  readonly month?: string | undefined;
  readonly show?: (typeof SHOW_OPTIONS)[number] | undefined;
};

/** The router reads a bare number in an address as one; a search is text. */
function readText(value: unknown): string | undefined {
  if (typeof value === "number") return String(value);
  return typeof value === "string" && value !== "" ? value : undefined;
}

export function readDetail(search: Search): DetailSearch {
  return {
    tx: readText(search["tx"]),
    account: readText(search["account"]),
    pick: readText(search["pick"]),
    figure: FIGURES.find((figure) => figure === search["figure"]),
    group: readText(search["group"]),
  };
}

export function readTransactionSearch(search: Search): TransactionSearch {
  const month = readText(search["month"]);
  return {
    search: readText(search["search"]),
    in: readText(search["in"]),
    category: readText(search["category"]),
    month:
      month !== undefined && /^\d{4}-(?:0[1-9]|1[0-2])$/u.test(month)
        ? month
        : undefined,
    show: SHOW_OPTIONS.find((option) => option === search["show"]),
  };
}
