import { searchText, zodSearch } from "@shepherdjerred/console-client";
import { useSearch } from "@tanstack/react-router";
import { z } from "zod";

import { StatusFilterSchema, type OutboxSearch } from "./format.ts";

/** A page's start: a whole number above zero, or it is the first page. */
const pageOffset = searchText
  .pipe(z.string().regex(/^\d+$/u))
  .transform(Number)
  .pipe(z.number().int().positive());

/**
 * `/`: the outbox, narrowed by `?status=`, `?client=` and `?q=`, from
 * `?offset=`.
 */
export const outboxSearch = zodSearch({
  status: StatusFilterSchema,
  client: searchText,
  q: searchText,
  offset: pageOffset,
});

const SearchRecordSchema = z.record(z.string(), z.unknown());

/**
 * The outbox search of the current location (empty off the outbox). The
 * routes are not registered globally (declaration merging needs an
 * `interface`, which the lint forbids), so the search is read loosely and
 * validated again here, typed.
 */
export function useOutboxSearch(): OutboxSearch {
  const search: unknown = useSearch({ strict: false });
  return outboxSearch(SearchRecordSchema.parse(search));
}
