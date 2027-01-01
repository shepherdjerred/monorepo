/** What a page's address can hold. An unknown value is ignored, not an error. */

type Search = Readonly<Record<string, unknown>>;

/** The parts of a month a person can open. */
export const FIGURES = [
  "pay",
  "sale",
  "uncounted_sale",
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
  /** A credit score's id, or `NEW_SCORE` to add some. */
  readonly score?: string | undefined;
  readonly benefit?: string | undefined;
  readonly owner?: string | undefined;
  readonly period?: string | undefined;
};

export const NEW_SCORE = "new";

export const NO_DETAIL: DetailSearch = {
  tx: undefined,
  account: undefined,
  pick: undefined,
  figure: undefined,
  group: undefined,
  score: undefined,
  benefit: undefined,
  owner: undefined,
  period: undefined,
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
    score: readText(search["score"]),
    benefit: readText(search["benefit"]),
    owner: readText(search["owner"]),
    period: readText(search["period"]),
  };
}

export type BenefitsSearch = {
  readonly in?: string | undefined;
  readonly status?: string | undefined;
  readonly year?: number | undefined;
  readonly membership?: boolean | undefined;
};

export function readBenefitsSearch(search: Search): BenefitsSearch {
  const year = readText(search["year"]);
  return {
    in: readText(search["in"]),
    status: readText(search["status"]),
    year:
      year !== undefined && /^20\d{2}$/u.test(year) ? Number(year) : undefined,
    membership: search["membership"] === true ? true : undefined,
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

export type ReviewSearch = {
  /** Everything that arrived, however it was filed. */
  readonly view?: "new" | undefined;
};

export function readReviewSearch(search: Search): ReviewSearch {
  return { view: search["view"] === "new" ? "new" : undefined };
}

export const RANGES = ["6M", "1Y", "3Y", "All"] as const;
export type Range = (typeof RANGES)[number];

export type TrendsSearch = {
  readonly range?: Range | undefined;
  /** The spending category drawn as a chart. */
  readonly category?: string | undefined;
};

export function readTrendsSearch(search: Search): TrendsSearch {
  return {
    range: RANGES.find((range) => range === search["range"]),
    category: readText(search["category"]),
  };
}
