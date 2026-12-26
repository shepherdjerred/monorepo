import {
  CHRONO_FILTERS,
  pickChoice,
  SEARCH_RANGES,
  SEARCH_SORTS,
  SEARCH_TYPES,
} from "@shepherdjerred/orange/shared/choices.ts";
import type { SearchQueryInput } from "@shepherdjerred/orange/shared/types.ts";

export const DEFAULT_SEARCH_ROUTE: SearchQueryInput = {
  q: "",
  type: "story",
  sort: "relevance",
  range: "all",
  page: 0,
};

/** A whole number from an address, if it is in range. */
function parseWhole(
  value: unknown,
  range: { readonly min: number; readonly max: number },
): number | undefined {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed >= range.min && parsed <= range.max
    ? parsed
    : undefined;
}

export function parsePageSearch(search: Record<string, unknown>) {
  return { page: parseWhole(search["page"], { min: 1, max: 20 }) ?? 1 };
}

export function parseChronoSearch(search: Record<string, unknown>) {
  return { filter: pickChoice(CHRONO_FILTERS, search["filter"]) };
}

export function parseFrontSearch(search: Record<string, unknown>) {
  const day = search["day"];
  return {
    day:
      typeof day === "string" && /^\d{4}-\d{2}-\d{2}$/u.test(day)
        ? day
        : undefined,
    page: parseWhole(search["page"], { min: 1, max: 10 }) ?? 1,
  };
}

function parseSearchText(value: unknown, maxLength: number): string {
  // The router reads digits in an address as a number.
  return typeof value === "string" || typeof value === "number"
    ? String(value).trim().slice(0, maxLength)
    : "";
}

export function parseSearchRoute(
  search: Record<string, unknown>,
): SearchQueryInput {
  const author = parseSearchText(search["author"], 64);
  const minPoints =
    search["minPoints"] === undefined
      ? undefined
      : parseWhole(search["minPoints"], { min: 0, max: 100_000 });
  return {
    q: parseSearchText(search["q"], 200),
    type: pickChoice(SEARCH_TYPES, search["type"]) ?? DEFAULT_SEARCH_ROUTE.type,
    sort: pickChoice(SEARCH_SORTS, search["sort"]) ?? DEFAULT_SEARCH_ROUTE.sort,
    range:
      pickChoice(SEARCH_RANGES, search["range"]) ?? DEFAULT_SEARCH_ROUTE.range,
    page: parseWhole(search["page"], { min: 0, max: 50 }) ?? 0,
    ...(author === "" ? {} : { author }),
    ...(minPoints === undefined ? {} : { minPoints }),
  };
}
