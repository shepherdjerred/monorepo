import { searchText, zodSearch } from "@shepherdjerred/console-client";
import { useSearch } from "@tanstack/react-router";
import { z } from "zod";

import { StatusFilterSchema, type OutboxSearch } from "./format.ts";

/** `/`: the outbox, narrowed by `?status=`, `?client=` and `?q=`. */
export const outboxSearch = zodSearch({
  status: StatusFilterSchema,
  client: searchText,
  q: searchText,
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
